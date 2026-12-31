/**
 * Plan Task 4 [U2]. grok session stats extractor (metadata only, G8).
 * A2: usage is not recorded in summary.json / chat_history.jsonl today, so tokens stay null unless a record carries `usage`.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { OtherAgentEntry } from "../../config/types";
import { projectOf } from "../project";
import { classifyTool } from "../tools";
import type { AdapterSessionStats } from "../types";
import { addTo, asNumber, asRecord, asString, bump, emptyTokens, minMaxIso, readJsonl, toIso } from "./common";

export function grokSummary(dir: string) {
  const summary = asRecord(JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"))) ?? {};
  const identity = projectOf(asString(asRecord(summary.info)?.cwd));
  return { summary, identity };
}

export function extractGrokStats(dir: string, entry: OtherAgentEntry): AdapterSessionStats {
  const { summary, identity } = grokSummary(dir);
  const info = asRecord(summary.info);
  const times: string[] = [];
  for (const key of ["created_at", "updated_at"]) {
    const t = toIso(summary[key]);
    if (t) times.push(t);
  }
  let model: string | null = asString(summary.current_model_id) ?? null;
  const tools: Record<string, number> = {};
  const mcp: Record<string, number> = {};
  const skills: Record<string, number> = {};
  const tokens = emptyTokens();
  let sawUsage = false;
  let messages = asNumber(summary.num_chat_messages) ?? null;
  let counted = 0;

  const chatPath = join(dir, "chat_history.jsonl");
  if (existsSync(chatPath)) {
    for (const rec of readJsonl(chatPath)) {
      if (rec.type === "user" || rec.type === "assistant") counted += 1;
      if (rec.type !== "assistant") continue;
      model = asString(rec.model_id) ?? model;
      const usage = asRecord(rec.usage);
      if (usage) {
        const input = asNumber(usage.input_tokens) ?? asNumber(usage.prompt_tokens);
        const output = asNumber(usage.output_tokens) ?? asNumber(usage.completion_tokens);
        const total = asNumber(usage.total_tokens);
        if (input !== undefined || output !== undefined || total !== undefined) {
          sawUsage = true;
          tokens.in = addTo(tokens.in, input);
          tokens.out = addTo(tokens.out, output);
          tokens.total = addTo(tokens.total, Math.max(total ?? 0, (input ?? 0) + (output ?? 0)));
        }
      }
      if (Array.isArray(rec.tool_calls)) {
        for (const call of rec.tool_calls) {
          const name = asString(asRecord(call)?.name);
          if (!name) continue;
          bump(tools, name);
          const cls = classifyTool(name);
          if (cls.kind === "mcp") bump(mcp, cls.server);
        }
      }
    }
    if (messages === null) messages = counted;
  }

  const { project, projectId } = identity;
  const { started, ended } = minMaxIso(times);
  return {
    id: asString(info?.id) ?? basename(dir),
    agent: "grok",
    alias: entry.alias,
    project,
    ...(projectId && { projectId }),
    model,
    started,
    ended,
    messages,
    activeMs: null, // no per-message timestamps stored
    tokens: sawUsage ? tokens : null,
    tools,
    mcp,
    skills,
  };
}
