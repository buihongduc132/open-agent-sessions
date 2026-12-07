/**
 * Plan Task 4 [U2]. claude session stats extractor (metadata only, G8).
 */
import { basename } from "node:path";
import type { OtherAgentEntry } from "../../config/types";
import { activeDurationMs } from "../duration";
import { resolveProject } from "../project";
import { classifyTool } from "../tools";
import type { AdapterSessionStats } from "../types";
import { addTo, asNumber, asRecord, asString, bump, emptyTokens, minMaxIso, readJsonl, toIso } from "./common";

function isToolResultOnly(content: unknown): boolean {
  if (!Array.isArray(content) || content.length === 0) return false;
  return content.every((b) => asRecord(b)?.type === "tool_result");
}

export function extractClaudeStats(filePath: string, entry: OtherAgentEntry): AdapterSessionStats {
  const records = readJsonl(filePath);
  const times: string[] = [];
  let cwd: string | undefined;
  let model: string | null = null;
  let messages = 0;
  const tools: Record<string, number> = {};
  const mcp: Record<string, number> = {};
  const skills: Record<string, number> = {};
  const seenToolIds = new Set<string>();
  // Streamed assistant messages repeat one message.id: keep the last usage of each id.
  const usageById = new Map<string, Record<string, unknown>>();
  const usageAnon: Record<string, unknown>[] = [];

  for (const rec of records) {
    const ts = toIso(rec.timestamp);
    if (ts) times.push(ts);
    if (!cwd) cwd = asString(rec.cwd);
    const type = rec.type;
    const message = asRecord(rec.message);
    if (type === "assistant" || (type === "user" && !isToolResultOnly(message?.content))) messages += 1;
    if (type !== "assistant" || !message) continue;

    const m = asString(message.model);
    if (m && m !== "<synthetic>") model = m;

    const usage = asRecord(message.usage);
    if (usage) {
      const id = asString(message.id);
      if (id) usageById.set(id, usage);
      else usageAnon.push(usage);
    }

    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        const b = asRecord(block);
        if (!b || b.type !== "tool_use") continue;
        const name = asString(b.name);
        if (!name) continue;
        const id = asString(b.id);
        if (id) {
          if (seenToolIds.has(id)) continue;
          seenToolIds.add(id);
        }
        bump(tools, name);
        const cls = classifyTool(name);
        if (cls.kind === "mcp") bump(mcp, cls.server);
        if (name === "Skill") {
          const skill = asString(asRecord(b.input)?.skill);
          if (skill) bump(skills, skill);
        }
      }
    }
  }

  const tokens = emptyTokens();
  let sawUsage = false;
  for (const usage of [...usageById.values(), ...usageAnon]) {
    sawUsage = true;
    tokens.in = addTo(tokens.in, asNumber(usage.input_tokens));
    tokens.out = addTo(tokens.out, asNumber(usage.output_tokens));
    tokens.cacheRead = addTo(tokens.cacheRead, asNumber(usage.cache_read_input_tokens));
    tokens.cacheWrite = addTo(tokens.cacheWrite, asNumber(usage.cache_creation_input_tokens));
  }
  if (sawUsage) tokens.total = (tokens.in ?? 0) + (tokens.out ?? 0);

  const { started, ended } = minMaxIso(times);
  return {
    id: basename(filePath, ".jsonl"),
    agent: "claude",
    alias: entry.alias,
    project: resolveProject(cwd),
    model,
    started,
    ended,
    messages,
    activeMs: activeDurationMs(times),
    tokens: sawUsage ? tokens : null,
    tools,
    mcp,
    skills,
  };
}
