/**
 * Plan Task 4 [U2]. pi session stats extractor (metadata only, G8).
 */
import { basename } from "node:path";
import type { OtherAgentEntry } from "../../config/types";
import { extractSkillReads } from "../../skill-usage/parser";
import { activeDurationMs } from "../duration";
import { resolveProject } from "../project";
import { classifyTool } from "../tools";
import type { AdapterSessionStats } from "../types";
import { addTo, asNumber, asRecord, asString, bump, emptyTokens, minMaxIso, readJsonl, toIso, warn } from "./common";

export function extractPiStats(filePath: string, entry: OtherAgentEntry): AdapterSessionStats {
  const records = readJsonl(filePath);
  const times: string[] = [];
  let cwd: string | undefined;
  let headerId: string | undefined;
  let changedModel: string | null = null;
  let messageModel: string | null = null;
  let messages = 0;
  const tools: Record<string, number> = {};
  const mcp: Record<string, number> = {};
  const skills: Record<string, number> = {};
  const tokens = emptyTokens();
  let sawUsage = false;

  for (const rec of records) {
    const ts = toIso(rec.timestamp);
    if (ts) times.push(ts);
    if (rec.type === "session") {
      cwd = asString(rec.cwd) ?? cwd;
      headerId = asString(rec.id) ?? headerId;
      continue;
    }
    if (rec.type === "model_change") {
      changedModel = asString(rec.modelId) ?? changedModel;
      continue;
    }
    if (rec.type !== "message") continue;
    const message = asRecord(rec.message);
    if (!message) continue;
    messages += 1;
    if (message.role !== "assistant") continue;
    messageModel = asString(message.model) ?? messageModel;

    const usage = asRecord(message.usage);
    if (usage) {
      const input = asNumber(usage.input);
      const output = asNumber(usage.output);
      const total = asNumber(usage.totalTokens);
      if (input !== undefined || output !== undefined || total !== undefined) {
        sawUsage = true;
        tokens.in = addTo(tokens.in, input);
        tokens.out = addTo(tokens.out, output);
        tokens.cacheRead = addTo(tokens.cacheRead, asNumber(usage.cacheRead));
        tokens.cacheWrite = addTo(tokens.cacheWrite, asNumber(usage.cacheWrite));
        tokens.total = addTo(tokens.total, total ?? (input ?? 0) + (output ?? 0));
      }
    }

    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        const b = asRecord(block);
        if (!b || b.type !== "toolCall") continue;
        const name = asString(b.name);
        if (!name) continue;
        bump(tools, name);
        const cls = classifyTool(name);
        if (cls.kind === "mcp") bump(mcp, cls.server);
      }
    }
  }

  try {
    for (const match of extractSkillReads(filePath)) bump(skills, match.skill);
  } catch (error) {
    warn(`skills not read for ${filePath} (${(error as Error).message})`);
  }

  const { started, ended } = minMaxIso(times);
  return {
    id: headerId ?? basename(filePath, ".jsonl"),
    agent: "pi",
    alias: entry.alias,
    project: resolveProject(cwd),
    model: changedModel ?? messageModel,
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
