/**
 * Item names (plan D0) and item files (D2). Pure.
 */
import type { ItemKind, RefKind, UseHow } from "./types";

/** Collects the refs of one record. The two hooks feed the load view (detect.ts::detectLoads) only. */
export type Sink = ((kind: RefKind, name: string, how: UseHow, loose?: boolean) => void) & {
  /** Every path argument, also one that is no item file. */
  path?: (path: string, how: UseHow) => void;
  /** The call looks for items. */
  search?: () => void;
};

/** A real item name; anything with `$`, `*`, `<`, spaces … is a placeholder or a pattern. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.+:-]*$/;

/** D0: `pi:x` / `cmd-pallet/x` -> cmd, `skill/x` -> skill, bare -> any; `_` segments are no item. */
export function normalizeName(raw: string): { kind: RefKind; name: string } | null {
  let name = raw.trim().replace(/^\//, "");
  let kind: RefKind = "any";
  // In this order so that `cmd-pallet/pi:x` loses both prefixes.
  for (const [prefix, k] of [["cmd-pallet/", "cmd"], ["skill/", "skill"], ["pi:", "cmd"]] as const) {
    if (name.startsWith(prefix)) {
      name = name.slice(prefix.length);
      kind = k;
    }
  }
  name = name.replace(/[.:-]+$/, "");
  if (name.split(/[/:]/).some((s) => s.startsWith("_"))) return null;
  name = name.slice(name.lastIndexOf("/") + 1);
  return NAME.test(name) ? { kind, name } : null;
}

/**
 * Cmd dirs: pi prompts, the cli-agent-cmd repo, the inject hook's cached clone of it, codex prompts, claude
 * commands; and the copies of cmds that agy reads as skills.
 */
const CMD_ROOT = String.raw`(?:^|\/)(?:\.pi\/agent\/prompts|cli-agent-cmd\/cmds\/pi|cmd-pallet\/repo\/cmds\/pi|\.codex[^/]*\/prompts|\.claude[^/]*\/commands\/pi)`;
const CMD_FILE = new RegExp(`${CMD_ROOT}\\/+([^/]+)\\.md$`);
/** A file behind a command: `_references` / `_script` below a cmd root. Text with shell signs is no file name. */
const CMD_REF = new RegExp(String.raw`${CMD_ROOT}\/+((?:_references|_script)\/(?:[^*$<>|&;()"'{}\\\s]*[^/*$<>|&;()"'{}\\\s]))$`);
const AGY_CMD_COPY = /(?:^|\/)\.gemini\/agy-cmd-skills\/+([^/]+)\/SKILL\.md$/;

/** A content hash as dir name (a bot's skill revision copies) is not a name. */
const HASH = /^[0-9a-f]{32,}$/;

function itemName(name: string | undefined): string | null {
  return name && NAME.test(name) && !HASH.test(name) ? name : null;
}

/** The item a file belongs to, or null. */
export function classifyPath(path: string): { kind: ItemKind; name: string } | null {
  if (!path.endsWith(".md")) return null;
  const cmd = CMD_FILE.exec(path) ?? AGY_CMD_COPY.exec(path);
  if (cmd) {
    const name = itemName(cmd[1]);
    return name ? { kind: "cmd", name } : null;
  }
  if (!path.endsWith("/SKILL.md")) return null;
  const parts = path.split("/").filter((p) => p !== "" && p !== ".");
  const at = parts.indexOf("skills");
  if (at < 0) return null;
  let i = at + 1;
  while (parts[i] === "active" || parts[i] === "disable") i++;
  if (i >= parts.length - 1) return null;
  let segment = parts[i];
  // hermes nests by category; `.system` / `synced` hold skills of others: the dir of SKILL.md names it.
  if (parts.slice(0, at).includes(".hermes") || segment.startsWith(".") || segment === "synced") segment = parts[parts.length - 2];
  const name = itemName(segment);
  return name ? { kind: "skill", name } : null;
}

/** A cmd root, or a `skills` folder below a dot dir of the home: what a search for items runs over. */
const CMD_DIR = new RegExp(`${CMD_ROOT}(?:\\/|$)`);
const SKILL_DIR = /(?:^|\/)\.[^./][^/]*(?:\/[^/]+)*?\/skills(?:\/|$)/;
export const inLoadRoot = (path: string): boolean => CMD_DIR.test(path) || SKILL_DIR.test(path);

const SKILL_SUBDIRS = new Set(["references", "scripts", "templates", "assets", "examples"]);

/** `<skill>/<path>` of a file in a skill folder that is not its SKILL.md, or null. */
function skillFile(path: string): string | null {
  if (!SKILL_DIR.test(path) || path.endsWith("/SKILL.md")) return null;
  const parts = path.split("/").filter((p) => p !== "" && p !== ".");
  const at = parts.indexOf("skills");
  let i = at + 1;
  while (parts[i] === "active" || parts[i] === "disable") i++;
  const rest = parts.slice(i);
  if (rest.length < 2) return null;
  let skill = 0;
  // hermes nests by category, `.system` / `synced` hold skills of others: the folder before a known subfolder
  if (parts.slice(0, at).includes(".hermes") || rest[0].startsWith(".") || rest[0] === "synced") {
    const sub = rest.findIndex((p, k) => k > 0 && SKILL_SUBDIRS.has(p));
    skill = sub > 0 ? sub - 1 : rest.length - 2;
  }
  const name = itemName(rest[skill]);
  return name && !/[*$<>]/.test(path) ? `${name}/${rest.slice(skill + 1).join("/")}` : null;
}

/** A tool result that was too large for the context and was saved by the harness. */
const SAVED = /(?:^|\/)\.claude[^/]*\/projects\/.+\/tool-results\/[^/]+$/;

/** A read of a path that is no item: a file behind an item, a saved result, or nothing. */
export function classifyExtra(path: string): { target: "ref" | "saved"; kind: RefKind; name: string } | null {
  if (SAVED.test(path)) return { target: "saved", kind: "any", name: path };
  const ref = CMD_REF.exec(path);
  if (ref) return { target: "ref", kind: "cmd", name: ref[1] };
  if (classifyPath(path)) return null;
  const file = skillFile(path);
  return file ? { target: "ref", kind: "skill", name: file } : null;
}

/** `a/{b,c}/d` -> `a/b/d`, `a/c/d` (bounded). */
export function expandBraces(text: string, limit = 200): string[] {
  const m = /\{([^{}$]*,[^{}]*)\}/.exec(text);
  if (!m || limit <= 1) return [text];
  const head = text.slice(0, m.index);
  const tail = text.slice(m.index + m[0].length);
  const out: string[] = [];
  for (const option of m[1].split(",")) {
    for (const v of expandBraces(head + option + tail, limit - out.length)) out.push(v);
    if (out.length >= limit) break;
  }
  return out;
}

/** A path argument (brace lists expanded) -> one ref per item file. */
export function pathUse(path: string, how: UseHow, add: Sink): void {
  for (const p of expandBraces(path)) {
    add.path?.(p, how);
    const item = classifyPath(p);
    if (item) add(item.kind, item.name, how);
  }
}
