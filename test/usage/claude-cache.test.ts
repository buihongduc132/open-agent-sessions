/**
 * GREEN-added coverage (not part of the RED set): the claude incremental cache must give the same result as a
 * cold read after appends (incl. a stream repeat split across runs), after a rewrite, and keep no text.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROMPT, SECRET, claudeRec, ctx, tmp, writeJsonl } from "./fixtures";
import { claudeUsageCache, extractClaudeUsage } from "../../src/usage/extract";

let root: string;
let done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => done());

const strip = (r: ReturnType<typeof extractClaudeUsage>) => ({ events: r.events, source: r.source });

describe("claude usage cache", () => {
  test("append-only reads equal a cold read; rewrite resets; cache holds no text", () => {
    const file = join(root, "p", "s.jsonl");
    const cachePath = join(root, "cache", "claude-main.json");
    writeJsonl(file, [claudeRec({ id: "m1", session: "s", input: 1, output: 2 })]);
    const warm1 = extractClaudeUsage([file], ctx("claude"), claudeUsageCache(cachePath));
    expect(warm1.events.length).toBe(1);

    // stream repeat of m1 + new m2, appended; the last line has no newline yet
    appendFileSync(file, JSON.stringify(claudeRec({ id: "m1", session: "s", input: 1, output: 5 })) + "\n");
    appendFileSync(file, JSON.stringify(claudeRec({ id: "m2", session: "s", input: 3, output: 4 })));
    const warm2 = extractClaudeUsage([file], ctx("claude"), claudeUsageCache(cachePath));
    const cold2 = extractClaudeUsage([file], ctx("claude"));
    expect(strip(warm2)).toEqual(strip(cold2));
    expect(warm2.source.superseded.events).toBe(1);
    expect(warm2.events.find((e) => e.requestId === "m1")!.output).toBe(5);

    // rewrite with a shorter file -> read again from the start
    writeFileSync(file, JSON.stringify(claudeRec({ id: "m9", session: "s", input: 7, output: 0 })) + "\n");
    const warm3 = extractClaudeUsage([file], ctx("claude"), claudeUsageCache(cachePath));
    expect(warm3.events.map((e) => e.requestId)).toEqual(["m9"]);
    expect(strip(warm3)).toEqual(strip(extractClaudeUsage([file], ctx("claude"))));

    const cached = readFileSync(cachePath, "utf8");
    expect(cached).not.toContain(PROMPT);
    expect(cached).not.toContain(SECRET);
  });
});
