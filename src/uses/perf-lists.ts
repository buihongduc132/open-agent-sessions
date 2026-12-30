/** Sizes of the always-present list of commands and skills (R14). Pure. */
import type { Size } from "./perf-types";

export interface ListSizes { cmd: Size; ref: Size; skill: Size }

/** Text of a claude `skill_listing` attachment: one `- name: description` per item. */
export function claudeList(_text: string): ListSizes {
  throw new Error("not implemented");
}
/** Developer message of codex that holds "### Available skills"; null = no such list. */
export function codexList(_text: string): ListSizes | null {
  throw new Error("not implemented");
}
/** System prompt of hermes that holds `<available_skills>`; null = no such list. */
export function hermesList(_prompt: string): ListSizes | null {
  throw new Error("not implemented");
}
