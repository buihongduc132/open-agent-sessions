/**
 * D3: which item files a shell command reads or writes, and the tool calls inside codex `exec` JavaScript.
 * A small quote-aware splitter, not a shell: heredoc bodies and comments are dropped, `VAR=path` and `cd` are followed.
 */
import { normalizeName, pathUse, type Sink } from "./names";

const READERS = new Set(["cat", "bat", "head", "tail", "less", "nl", "awk"]);
const PREFIX_WORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "time", "nohup", "nice", "command", "exec"]);
const HEREDOC = /<<-?\s*(\\?)(["']?)([A-Za-z_][A-Za-z0-9_]*)\2/g;

/** Remove heredoc bodies: their lines are data, not commands. */
function dropHeredocs(command: string): string {
  if (!command.includes("<<")) return command;
  const out: string[] = [];
  const pending: string[] = [];
  for (const line of command.split("\n")) {
    if (pending.length) {
      if (line.trim() === pending[0]) pending.shift();
      continue;
    }
    out.push(line);
    for (const m of line.matchAll(HEREDOC)) pending.push(m[3]);
  }
  return out.join("\n");
}

/** Segments (split on `&&`, `||`, `;`, `|`, `&`, newline outside quotes), each a list of unquoted words. */
function segments(command: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let word = "";
  let has = false;
  let quote = "";
  const endWord = () => {
    if (has) words.push(word);
    word = "";
    has = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length) out.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      has = true;
    } else if (c === "\\") {
      const next = command[++i];
      if (next !== "\n" && next !== undefined) {
        word += next;
        has = true;
      }
    } else if (c === "#" && !has) {
      const nl = command.indexOf("\n", i);
      i = nl < 0 ? command.length : nl - 1;
    } else if (c === " " || c === "\t" || c === "\r") {
      endWord();
    } else if (c === "\n" || c === ";" || c === "|" || (c === "&" && command[i - 1] !== ">" && command[i + 1] !== ">")) {
      endSegment();
    } else if (c === ">") {
      // keep the redirect as its own word
      if (has && /^\d$|^&$/.test(word)) {
        word = "";
        has = false;
      }
      endWord();
      if (command[i + 1] === ">") i++;
      words.push(">");
    } else {
      word += c;
      has = true;
    }
  }
  endSegment();
  return out;
}

const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/;

function substitute(word: string, vars: Map<string, string>): string {
  if (!vars.size || !word.includes("$")) return word;
  return word.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (all, a, b) => vars.get(a ?? b) ?? all);
}

function joinPath(cwd: string | null, path: string): string {
  if (!cwd || path.startsWith("/") || path.startsWith("~") || path.startsWith("$")) return path;
  return `${cwd.replace(/\/+$/, "")}/${path.replace(/^\.\//, "")}`;
}

/** Index of the command word: after env assignments, `sudo`, `timeout N`, shell keywords and `(`. */
function commandStart(words: string[], vars: Map<string, string>): number {
  let i = 0;
  while (i < words.length) {
    const w = words[i].replace(/^\(+/, "");
    words[i] = w;
    const assign = ASSIGN.exec(w);
    if (assign) {
      vars.set(assign[1], substitute(assign[2], vars));
      i++;
    } else if (w === "" || PREFIX_WORDS.has(w) || w === "export" || w === "local") {
      i++;
    } else if (w === "sudo" || w === "timeout" || w === "stdbuf" || w === "env") {
      i++;
      while (i < words.length && words[i].startsWith("-")) i += /^-(u|g|k|s)$/.test(words[i]) ? 2 : 1;
      if (w === "timeout") i++; // the duration
    } else break;
  }
  return i;
}

function runSegments(command: string, start: string | null, add: Sink, depth: number): void {
  const vars = new Map<string, string>();
  let cwd = start;
  for (const words of segments(dropHeredocs(command))) {
    const i = commandStart(words, vars);
    if (i >= words.length) continue;
    const cmd = words[i].slice(words[i].lastIndexOf("/") + 1);
    const args: string[] = [];
    for (let k = i + 1; k < words.length; k++) {
      const w = substitute(words[k], vars).replace(/\)+$/, "");
      if (w === ">") {
        // a redirect target is written
        const target = words[++k];
        if (target !== undefined) pathUse(joinPath(cwd, substitute(target, vars)), "edit", add);
      } else args.push(w);
    }
    if (cmd === "cd" || cmd === "pushd") {
      const dir = args.find((a) => !a.startsWith("-"));
      if (dir) cwd = joinPath(cwd, dir);
    } else if (READERS.has(cmd)) {
      for (const a of args) if (!a.startsWith("-")) pathUse(joinPath(cwd, a), "read", add);
    } else if (cmd === "sed") {
      const inPlace = args.some((a) => /^-[A-Za-z]*i/.test(a) || a.startsWith("--in-place"));
      const quiet = args.some((a) => /^-[A-Za-z]*n[A-Za-z]*$/.test(a) || a === "--quiet" || a === "--silent");
      if (inPlace || quiet) for (const a of args) if (!a.startsWith("-")) pathUse(joinPath(cwd, a), inPlace ? "edit" : "read", add);
    } else if (cmd === "cmd-pallet") {
      const [verb, name] = args.filter((a) => !a.startsWith("-"));
      if ((verb === "read" || verb === "get" || verb === "run") && name) {
        const n = normalizeName(name);
        if (n) add(n.kind, n.name, "called");
      }
    } else if ((cmd === "bash" || cmd === "sh" || cmd === "zsh") && depth < 2) {
      const c = args.findIndex((a) => /^-[a-z]*c$/.test(a));
      if (c >= 0 && args[c + 1]) runSegments(args[c + 1], cwd, add, depth + 1);
    }
  }
}

/** `command` = shell text, or argv (`["cat", path]`, `["bash", "-lc", script]`). */
export function shellUses(command: unknown, cwd: string | undefined, add: Sink): void {
  if (typeof command === "string") return runSegments(command, cwd ?? null, add, 0);
  if (!Array.isArray(command)) return;
  const argv = command.filter((a): a is string => typeof a === "string");
  const shell = /(^|\/)(bash|sh|zsh)$/.test(argv[0] ?? "");
  const c = shell ? argv.findIndex((a) => /^-[a-z]*c$/.test(a)) : -1;
  const text = c >= 0 ? (argv[c + 1] ?? "") : argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(" ");
  runSegments(text, cwd ?? null, add, 0);
}

// ---------------------------------------------------------------- codex exec

const LITERAL = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/g;
const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" };

const unquote = (literal: string): string => literal.slice(1, -1).replace(/\\([\s\S])/g, (_, c: string) => ESCAPES[c] ?? c);

/** Text of a call's argument list, from the `(` at `open` to its matching `)`; strings are skipped as units. */
function argumentText(js: string, open: number): string {
  let depth = 0;
  for (let i = open; i < js.length; i++) {
    const c = js[i];
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < js.length && js[i] !== c; i++) if (js[i] === "\\") i++;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return js.slice(open + 1, i);
  }
  return js.slice(open + 1);
}

const PROPS = ["cmd", "command", "name", "subaction", "path", "file_path", "workdir", "skill"];
const PROP = new RegExp(`(?:^|[{,]\\s*)["']?(${PROPS.join("|")})["']?\\s*:\\s*(${LITERAL.source})`, "g");

function props(args: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of args.matchAll(PROP)) out[m[1]] ??= unquote(m[2]);
  return out;
}

/** Each `tools.<name>(...)` goes back through `call`; a shell call without a literal command -> every literal. */
export function codexCalls(js: string, call: (name: string, input: unknown) => void, add: Sink): void {
  let allLiterals = false;
  for (const m of js.matchAll(/\btools\.([A-Za-z0-9_]+)\s*\(/g)) {
    const name = m[1];
    const args = argumentText(js, m.index! + m[0].length - 1);
    if (name === "apply_patch") {
      for (const literal of js.match(LITERAL) ?? []) {
        const text = unquote(literal);
        if (text.includes("*** ")) call(name, text);
      }
      continue;
    }
    const input = props(args);
    if ((name === "exec_command" || name === "shell_command") && input.cmd === undefined && input.command === undefined) {
      allLiterals = true;
      continue;
    }
    call(name, input);
  }
  if (allLiterals) for (const literal of js.match(LITERAL) ?? []) shellUses(unquote(literal), undefined, add);
}
