/**
 * The cmds and skills that exist (plan B7), with age and former names from git history.
 * A shallow clone proves no age: its history is taken from the full clone of the same origin, else `addedAt` = null.
 */
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { toIso } from "../stats/extract/common";
import type { CatalogEntry, ItemKind } from "./types";

function git(cwd: string, args: string[]): string | null {
  const p = Bun.spawnSync(["git", "-C", cwd, "-c", "core.quotepath=false", "-c", "diff.renameLimit=20000", ...args], {
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env },
  });
  return p.exitCode === 0 ? p.stdout.toString() : null;
}

interface Repo {
  root: string;
  shallow: boolean;
  origin: string | null;
}

/** `git@host:a/b.git`, `https://host/a/b` … -> `host/a/b`. */
const originKey = (url: string): string =>
  url.replace(/^[a-z+]+:\/\//i, "").replace(/^[^@/]*@/, "").replace(":", "/").replace(/(\.git)?\/*$/, "");

function repoOf(dir: string, memo: Map<string, Repo | null>): Repo | null {
  const root = git(dir, ["rev-parse", "--show-toplevel"])?.trim();
  if (!root) return null;
  let repo = memo.get(root);
  if (repo === undefined) {
    repo = {
      root,
      shallow: git(root, ["rev-parse", "--is-shallow-repository"])?.trim() === "true",
      origin: git(root, ["config", "--get", "remote.origin.url"])?.trim() || null,
    };
    memo.set(root, repo);
  }
  return repo;
}

/** The repo whose history dates an item of `repo`, or null. */
function historyRoot(repo: Repo | null, home: string, memo: Map<string, Repo | null>): string | null {
  if (!repo) return null;
  if (!repo.shallow) return repo.root;
  if (!repo.origin) return null;
  const name = basename(repo.origin.replace(/(\.git)?\/*$/, "")).split(":").pop()!;
  const full = join(home, "Documents", "Projects", "bhd", name);
  if (!existsSync(full)) return null;
  const other = repoOf(full, memo);
  return other && !other.shallow && other.origin && originKey(other.origin) === originKey(repo.origin) ? other.root : null;
}

interface History {
  /** Item name -> date of the first commit that added it (in any dir). */
  added: Map<string, string>;
  /** New name -> the names it was renamed from. */
  renamedFrom: Map<string, Set<string>>;
}

/** Item name of a repo path: `…/<name>.md` (cmd) or `…/<name>/SKILL.md` (skill); `_` parts are no item. */
function repoName(kind: ItemKind, path: string): string | null {
  const parts = path.split("/");
  if (parts.some((p) => p.startsWith("_"))) return null;
  const file = parts[parts.length - 1];
  if (kind === "skill") return file === "SKILL.md" && parts.length > 1 ? parts[parts.length - 2] : null;
  return file.endsWith(".md") && file !== "SKILL.md" ? file.slice(0, -3) : null;
}

function readHistory(root: string, kind: ItemKind): History {
  const history: History = { added: new Map(), renamedFrom: new Map() };
  const log = git(root, ["log", "-M", "--diff-filter=AR", "--name-status", "--format=%x01%aI"]) ?? "";
  let date: string | undefined;
  for (const line of log.split("\n")) {
    if (line.startsWith("\u0001")) {
      date = toIso(line.slice(1));
      continue;
    }
    const [status, from, to] = line.split("\t");
    if (!date || !from) continue;
    const name = repoName(kind, to ?? from);
    if (!name) continue;
    const known = history.added.get(name);
    if (!known || date < known) history.added.set(name, date);
    const old = status.startsWith("R") ? repoName(kind, from) : null;
    if (old && old !== name) {
      const set = history.renamedFrom.get(name) ?? new Set<string>();
      history.renamedFrom.set(name, set.add(old));
    }
  }
  return history;
}

/** First add date over the name and every earlier name; earlier names that no current item carries. */
function lineage(history: History, name: string, current: Set<string>): { addedAt: string | null; formerNames: string[] } {
  const names = new Set([name]);
  for (const n of names) for (const old of history.renamedFrom.get(n) ?? []) names.add(old);
  const dates = [...names].map((n) => history.added.get(n)).filter((d): d is string => !!d).sort();
  return { addedAt: dates[0] ?? null, formerNames: [...names].filter((n) => !current.has(n)).sort() };
}

/** `description:` of the frontmatter (plain, quoted or block). */
function describe(path: string): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8").slice(0, 8000);
  } catch {
    return "";
  }
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const lines = front.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith("description:"));
  if (at < 0) return "";
  let value = lines[at].slice("description:".length).trim();
  const more: string[] = [];
  for (let i = at + 1; i < lines.length && /^\s+\S/.test(lines[i]); i++) more.push(lines[i].trim());
  if (/^[>|][+-]?$/.test(value)) value = more.join(" ");
  else if (more.length) value = [value, ...more].join(" ");
  if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\"/g, '"');
  else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1).replace(/''/g, "'");
  return value.trim();
}

/** cmd name -> family, from `<repo>/cmd-family/*.yml` (`family:` + `- cmd:`). */
function families(repo: string): Map<string, string> {
  const out = new Map<string, string>();
  const dir = join(repo, "cmd-family");
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml")).sort();
  } catch {
    return out;
  }
  for (const file of files) {
    const text = readFileSync(join(dir, file), "utf8");
    const family = /^family:\s*["']?([^"'\s#]+)/m.exec(text)?.[1];
    if (!family) continue;
    for (const m of text.matchAll(/^\s*-\s*cmd:\s*["']?([^"'\s#]+)/gm)) if (!out.has(m[1])) out.set(m[1], family);
  }
  return out;
}

interface Item {
  kind: ItemKind;
  name: string;
  path: string;
}

const realOr = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};

function cmdItems(home: string): Item[] {
  const dir = realOr(join(home, ".pi", "agent", "prompts"));
  return list(dir)
    .filter((f) => f.endsWith(".md") && !f.startsWith("_") && !f.startsWith(".") && existsSync(join(dir, f)))
    .map((f) => ({ kind: "cmd" as const, name: f.slice(0, -3), path: join(dir, f) }));
}

/** Top level of the shared skills dir, plus pi skills that are not among them. */
function skillItems(home: string): Item[] {
  const found = new Map<string, Item>();
  for (const dir of [join(home, ".agents", "skills"), join(home, ".pi", "agent", "skills")]) {
    for (const name of list(dir)) {
      if (name.startsWith(".") || name === "synced" || found.has(name)) continue;
      const path = join(dir, name, "SKILL.md");
      if (existsSync(path)) found.set(name, { kind: "skill", name, path: realOr(path) });
    }
  }
  return [...found.values()];
}

export function loadCatalog(opts: { home?: string } = {}): CatalogEntry[] {
  const home = opts.home ?? (process.env.HOME || homedir());
  const repos = new Map<string, Repo | null>();
  const dirs = new Map<string, { repo: Repo | null; history: string | null }>();
  const histories = new Map<string, History>();
  const empty: History = { added: new Map(), renamedFrom: new Map() };
  const items = [...cmdItems(home), ...skillItems(home)];
  const current: Record<ItemKind, Set<string>> = { cmd: new Set(), skill: new Set() };
  for (const item of items) current[item.kind].add(item.name);
  const familyOf = new Map<string, Map<string, string>>();

  return items.map((item) => {
    const dir = dirname(item.path);
    let at = dirs.get(dir);
    if (!at) {
      const repo = repoOf(dir, repos);
      at = { repo, history: historyRoot(repo, home, repos) };
      dirs.set(dir, at);
    }
    let history = empty;
    if (at.history) {
      const key = `${item.kind}:${at.history}`;
      history = histories.get(key) ?? readHistory(at.history, item.kind);
      histories.set(key, history);
    }
    let family: string | null = null;
    if (item.kind === "cmd") {
      const repo = at.repo?.root ?? dirname(dirname(dir));
      const map = familyOf.get(repo) ?? families(repo);
      familyOf.set(repo, map);
      family = map.get(item.name) ?? null;
    }
    const description = describe(item.path);
    let bodyBytes = 0;
    try {
      bodyBytes = statSync(item.path).size;
    } catch {
      bodyBytes = 0;
    }
    const descBytes = item.kind === "skill" ? Buffer.byteLength(`${item.name}\n${description}`) : 0;
    return {
      kind: item.kind,
      name: item.name,
      description,
      family,
      legacy: description.startsWith("LEGACY"),
      ...lineage(history, item.name, current[item.kind]),
      path: item.path,
      descBytes,
      bodyBytes,
    };
  });
}
