/** Sizes of the always-present list of commands and skills (R14). Pure: the text is measured, never kept. */
import type { Size } from "./perf-types";

export interface ListSizes { cmd: Size; ref: Size; skill: Size }

const empty = (): ListSizes => ({ cmd: { lines: 0, chars: 0 }, ref: { lines: 0, chars: 0 }, skill: { lines: 0, chars: 0 } });

/** `- name…` starts an item; other lines belong to the item before them. `group` = the group of an item line. */
function sizes(lines: string[], group: (line: string) => keyof ListSizes): ListSizes {
  const out = empty();
  let at: Size | null = null;
  for (const line of lines) {
    if (line.startsWith("- ")) {
      at = out[group(line)];
      at.lines++;
    } else if (!line.trim()) continue;
    if (at) at.chars += line.length + 1;
  }
  return out;
}

/** `pi:x` = a command; `pi:_…` and `pi:a:b` are files below the prompts folder; all other names are skills. */
function claudeGroup(line: string): keyof ListSizes {
  const end = line.indexOf(": ", 2);
  const name = line.slice(2, end < 0 ? undefined : end);
  if (!name.startsWith("pi:")) return "skill";
  const rest = name.slice(3);
  return rest.includes(":") || rest.startsWith("_") ? "ref" : "cmd";
}

/** Text of a claude `skill_listing` attachment: one `- name: description` per item. */
export function claudeList(text: string): ListSizes {
  return sizes(text.split("\n"), claudeGroup);
}

/** Developer message of codex that holds "### Available skills"; null = no such list. */
export function codexList(text: string): ListSizes | null {
  for (const head of text.matchAll(/^### Available skills[ \t\r]*$/gm)) {
    const rest = text.slice(head.index! + head[0].length + 1);
    const end = rest.search(/^(?:#|<\/skills_instructions>)/m);
    const out = sizes((end < 0 ? rest : rest.slice(0, end)).split("\n"), () => "skill");
    if (out.skill.lines) return out;
  }
  return null;
}

/** System prompt of hermes that holds `<available_skills>`; null = no such list. Every line in it counts. */
export function hermesList(prompt: string): ListSizes | null {
  const open = /^[ \t]*<available_skills>[ \t\r]*$/m.exec(prompt);
  if (!open) return null;
  const rest = prompt.slice(open.index + open[0].length + 1);
  const close = rest.search(/^[ \t]*<\/available_skills>/m);
  if (close < 0) return null;
  const out = empty();
  for (const line of rest.slice(0, close).split("\n")) {
    if (!line.trim()) continue;
    out.skill.lines++;
    out.skill.chars += line.length + 1;
  }
  return out;
}
