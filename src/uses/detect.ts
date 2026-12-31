/**
 * Detection rules of `oas skills` (plan Contract D0-D4, D8, A1). Pure: text / tool call -> UseRef[].
 * Shell and codex-JavaScript parsing live in detect-shell.ts. A rule change needs a USES_RULES_VERSION bump.
 */
import { asRecord, asString } from "../stats/extract/common";
import { classifyPath, normalizeName, pathUse, type Sink } from "./names";
import { codexCalls, shellUses } from "./detect-shell";
import { SCAN_LIMIT, type RefKind, type UseHow, type UseRef } from "./types";

export { normalizeName };
export type { Sink };

/** Slash commands of the harnesses themselves: a typed `/x` of one of these is no item use. */
export const BUILTIN_SLASH: ReadonlySet<string> = new Set([
  "help", "clear", "compact", "model", "status", "config", "init", "exit", "quit", "resume", "context", "cost",
  "usage", "login", "logout", "mcp", "memory", "agents", "hooks", "permissions", "plugin", "plan", "branch",
  "rewind", "fast", "effort", "review", "doctor", "export", "ide", "theme", "vim", "bug", "feedback", "tasks",
  "skills", "reload-plugins", "new", "fork", "goal", "loop",
]);

const SHELL_TOOLS = new Set([
  "Bash", "bash", "shell", "shell_command", "exec_command", "terminal", "run_command", "run_terminal_command",
  "local_shell", "Monitor",
]);
const READ_TOOLS = new Set(["Read", "read", "read_file", "view_file", "read_multiple_files"]);
const WRITE_TOOLS = new Set([
  "Edit", "Write", "MultiEdit", "NotebookEdit", "edit", "write", "edit_file", "write_file", "patch", "apply_patch",
  "skill_manage", "replace_file_content", "multi_replace_file_content", "write_to_file", "search_replace",
]);
const PATH_KEYS = ["file_path", "Path", "path", "filePath", "target_file", "AbsolutePath", "TargetFile", "notebook_path"];
const PATCH_HEADER = /^\*\*\* (?:(?:Update|Add|Delete) File|Move to): (.+?)\s*$/gm;

/** One ref per (kind, name, how, loose). */
function refSet(): { add: Sink; list: () => UseRef[] } {
  const refs = new Map<string, UseRef>();
  return {
    add: (kind, name, how, loose = false) => void refs.set(`${kind}\u0000${name}\u0000${how}\u0000${loose}`, { kind, name, how, loose }),
    list: () => [...refs.values()],
  };
}

function byName(raw: unknown, how: UseHow, add: Sink, kind?: RefKind): void {
  if (typeof raw !== "string") return;
  const n = normalizeName(raw);
  if (n) add(kind ?? n.kind, n.name, how);
}

function parsed(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const t = value.trimStart();
  if (!t.startsWith("{") && !t.startsWith("[")) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function fileUses(tool: string, input: unknown, add: Sink): void {
  const how: UseHow = READ_TOOLS.has(tool) ? "read" : "edit";
  const rec = asRecord(input);
  if (tool === "skill_manage" && rec) byName(rec.name, "edit", add, "skill");
  if (tool === "apply_patch" || tool === "patch") {
    const text = typeof input === "string" ? input : [rec?.input, rec?.patch, rec?.patchText].find((v) => typeof v === "string");
    if (typeof text === "string") for (const m of text.matchAll(PATCH_HEADER)) pathUse(m[1], "edit", add);
  }
  if (!rec) return;
  for (const key of PATH_KEYS) {
    const p = rec[key];
    if (typeof p === "string") pathUse(p, how, add);
  }
  if (Array.isArray(rec.paths)) for (const p of rec.paths) if (typeof p === "string") pathUse(p, how, add);
}

function walk(tool: string, raw: unknown, add: Sink, depth: number): void {
  if (depth > 4) return;
  // codex `exec`: the input is JavaScript that calls tools.<name>({...}).
  if (tool === "exec") {
    const js = typeof raw === "string" ? raw : asString(asRecord(raw)?.input);
    if (js !== undefined) return codexCalls(js, (name, input) => walk(name, input, add, depth + 1), add);
  }
  const input = tool === "apply_patch" ? raw : parsed(raw);
  const rec = asRecord(input);

  if (rec) {
    if (tool.endsWith("call_mcp_tool")) {
      const inner = asString(rec.ToolName);
      if (inner) walk(inner, rec.Arguments ?? {}, add, depth + 1);
      return;
    }
    if (tool === "tool_call") {
      const calls = parsed(rec.calls);
      for (const c of Array.isArray(calls) ? calls : [rec]) {
        const call = asRecord(c);
        const inner = asString(call?.name);
        if (inner) walk(inner, call!.arguments ?? {}, add, depth + 1);
      }
      return;
    }
    if (tool === "use_tool" || tool.endsWith("hub_invoke")) {
      const inner = asString(rec.tool_name);
      if (inner) walk(inner, rec.tool_input ?? rec.arguments ?? {}, add, depth + 1);
      return;
    }
    if (tool === "Skill") return byName(rec.skill, "called", add);
    if (tool === "skill" || tool === "skill_view") return byName(rec.name, "called", add);
    if (tool.endsWith("cmd_get")) return byName(rec.name, "called", add);
    if (tool.endsWith("cmd_palette")) {
      if (rec.subaction === "read" || rec.subaction === "run") byName(rec.name, "called", add);
      return;
    }
    if (SHELL_TOOLS.has(tool)) {
      const action = asRecord(rec.action);
      const command = rec.command ?? rec.cmd ?? rec.CommandLine ?? action?.command;
      const cwd = asString(rec.workdir) ?? asString(rec.cwd) ?? asString(rec.Cwd);
      shellUses(command, cwd, add);
      return;
    }
  }
  if (READ_TOOLS.has(tool) || WRITE_TOOLS.has(tool)) fileUses(tool, input, add);
}

/** True when a tool call is a cmd/skill discovery action (search/list) rather than a direct load. */
export function isDiscoveryCall(tool: string, raw: unknown, depth = 0): boolean {
  if (depth > 4) return false;
  const input = parsed(raw);
  const rec = asRecord(input);
  if (rec) {
    if (tool.endsWith("call_mcp_tool")) {
      const inner = asString(rec.ToolName);
      return inner ? isDiscoveryCall(inner, rec.Arguments ?? {}, depth + 1) : false;
    }
    if (tool === "tool_call") {
      const calls = parsed(rec.calls);
      for (const c of Array.isArray(calls) ? calls : [rec]) {
        const call = asRecord(c);
        const inner = asString(call?.name);
        if (inner && isDiscoveryCall(inner, call!.arguments ?? {}, depth + 1)) return true;
      }
      return false;
    }
    if (tool === "use_tool" || tool.endsWith("hub_invoke")) {
      const inner = asString(rec.tool_name);
      return inner ? isDiscoveryCall(inner, rec.tool_input ?? rec.arguments ?? {}, depth + 1) : false;
    }
  }
  if (tool.endsWith("cmd_search") || tool.endsWith("cmd_list")) return true;
  if (tool.endsWith("cmd_palette") && rec) {
    const act = asString(rec.subaction) ?? asString(rec.action);
    return act === "search" || act === "list";
  }
  if (SHELL_TOOLS.has(tool) && rec) {
    const action = asRecord(rec.action);
    const command = rec.command ?? rec.cmd ?? rec.CommandLine ?? action?.command;
    const cmdStr = Array.isArray(command) ? command.join(" ") : asString(command);
    if (cmdStr) {
      if (/\bcmd-pallet\s+(?:search|list)\b/.test(cmdStr)) return true;
      if (/\b(?:rg|fd|find)\b/.test(cmdStr) && /(?:cmds|skills|prompts)\//.test(cmdStr)) return true;
    }
  }
  return false;
}

/** `input` = argument object, or the JavaScript of codex `exec`, or the patch string of `apply_patch`. */
export function detectToolUse(toolName: string, input: unknown): UseRef[] {
  const refs = refSet();
  walk(toolName, input, refs.add, 0);
  const list = refs.list();
  // D4: one call that opens more than SCAN_LIMIT items is an audit, not a use.
  if (new Set(list.map((r) => `${r.kind}:${r.name}`)).size <= SCAN_LIMIT) return list;
  const scan = refSet();
  for (const r of list) scan.add(r.kind, r.name, "scan", r.loose);
  return scan.list();
}

const MARKER = /<auto-injected-cmd-pallet-content: ([^>\n]+?)>\r?\n<location> ([^\n]+?) \(match: /g;

/** Inject-hook blocks: one typed ref per marker. The file body and later `(READ by …)` lines are no use. */
export function detectInjected(text: string): UseRef[] {
  const refs = refSet();
  if (ROOM_BOT.test(text.trimStart())) return refs.list();
  for (const m of text.matchAll(MARKER)) {
    const n = normalizeName(m[1]);
    if (n) refs.add(classifyPath(m[2])?.kind ?? (m[2].endsWith("SKILL.md") ? "skill" : "cmd"), n.name, "typed");
  }
  return refs.list();
}

/** Texts written by a harness, not by the person or agent who asks (D7). */
const NOT_TYPED = [
  "# AGENTS.md instructions", "<environment_context", "<user_instructions", "<system-reminder", "<task-notification",
  "<local-command-stdout", "<local-command-caveat", "<bash-stdout", "<bash-input",
  "[IMPORTANT: Background process", "[CONTEXT COMPACTION", "[Your active task list", "[ASYNC DELEGATION",
  "[System: ", "This session is being continued from a previous conversation",
];
/** Background-process notices and a bot's internal memory jobs (the conversation is their data). */
const NOT_TYPED_RE = /^(?:\[IMPORTANT: \d+ background process|You are the [A-Z][A-Z ]+ step (?:of|for) )/;

/** Quoted or injected background inside a typed message: never a request. */
const BACKGROUND: RegExp[] = [
  /\[slack-context v1[\s\S]*?\[end slack-context\]/g,
  /\[Thread context — prior messages[\s\S]*?\[End of thread context\]/g,
  /\[Replying to: "[\s\S]*?"\]/g,
  /<auto-injected-cmd-pallet-content: ([^>\n]+)>\r?\n<location>[\s\S]*?(?:<auto-injected-cmd-pallet-content: \1\/>|$)/g,
  /<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g,
  /```[\s\S]*?(?:```|$)/g,
  /~~~[\s\S]*?(?:~~~|$)/g,
  /`[^`\n]*`/g,
];

const EMOJI_CMD = /:cmd-pallet-([A-Za-z0-9_.+-]+):/g;
const EMOJI_SKILL = /:cli-skill-([A-Za-z0-9_.+-]+):/g;
const SLASH_CMD = /(?<![\w/.-])cmd-pallet\/([A-Za-z0-9_.:-]+)(?![A-Za-z0-9_.:/-])/g;
const SLASH_SKILL = /(?<![\w/.-])skill\/([A-Za-z0-9_.:-]+)(?![A-Za-z0-9_.:/-])/g;
const COMMAND_NAME = /<command-name>([^<\s]+)<\/command-name>/g;
const LEADING = /(?:^|\n)[ \t]*\/([A-Za-z0-9][A-Za-z0-9_.:-]*)(?=[ \t\r\n,;!?]|$)/g;

/** `<command-name>` and a leading `/x`: built-ins skipped on the raw text, so `/pi:help` still counts (A1.3: kind any). */
function slashUse(raw: string, add: Sink): void {
  const bare = raw.replace(/^\//, "").replace(/[.:]+$/, "");
  if (!BUILTIN_SLASH.has(bare)) byName(bare, "typed", add);
}

/** OpenMausBot puts its system prompt into the user message: only what follows the send time is the message. */
const BOT_PREAMBLE = /^(?:You are [^\n]{0,200}\bin OpenMausBot\b|Context from OpenMausBot updated)/;
const SENT_AT = /Current time when this message was sent:[^\n]*\n/g;
/** A room bot gets the whole room history in every message: nothing in it is typed for this session. */
const ROOM_BOT = /^You are [^\n]{0,200}\ba bot in the room "[^\n]{0,200}" in OpenMausBot\b/;

function sent(text: string): string {
  if (!BOT_PREAMBLE.test(text)) return text;
  const last = [...text.matchAll(SENT_AT)].pop();
  return last ? text.slice(last.index! + last[0].length) : "";
}

/** D8: the exact forms of the inject hook in text the user (or a calling agent) wrote. */
export function detectTyped(text: string): UseRef[] {
  const start = text.trimStart();
  if (NOT_TYPED.some((p) => start.startsWith(p)) || NOT_TYPED_RE.test(start) || ROOM_BOT.test(start)) return [];
  let body = sent(start);
  for (const re of BACKGROUND) body = body.replace(re, " ");
  const current = body.indexOf("[current message");
  if (current >= 0) {
    const close = body.indexOf("]", current);
    body = close >= 0 ? body.slice(close + 1) : "";
  }
  const refs = refSet();
  const loose = (re: RegExp, kind: RefKind) => {
    for (const m of body.matchAll(re)) {
      const n = normalizeName(m[1]);
      if (n) refs.add(kind, n.name, "typed", true);
    }
  };
  loose(EMOJI_CMD, "cmd");
  loose(EMOJI_SKILL, "skill");
  loose(SLASH_CMD, "cmd");
  loose(SLASH_SKILL, "skill");
  for (const m of body.matchAll(COMMAND_NAME)) slashUse(m[1], refs.add);
  for (const m of body.matchAll(LEADING)) slashUse(m[1], refs.add);
  return refs.list();
}
