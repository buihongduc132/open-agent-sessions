import { contentEvidence, markCopies, tokenFallback } from "./evidence";
/**
 * File-backed usage extractors: pi, antigravity (agy), gemini CLI, and the stats-row fallback (plan R2, A2).
 */
import { Database } from "bun:sqlite";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { asRecord, asString, readJsonl, toIso } from "../stats/extract/common";
import { projectOf } from "../stats/project";
import type { AdapterSessionStats } from "../stats/types";
import { Acc, base, measured, n, nonNeg, touchedSince, type ExtractCtx, type ExtractResult } from "./extract-core";
import type { UsageEvent } from "./types";

// ---------------------------------------------------------------- pi

export function extractPiUsage(files: string[], ctx: ExtractCtx): ExtractResult {
  const acc = new Acc(ctx);
  for (const file of files) {
    if (!touchedSince(file, ctx.window.since)) continue;
    try {
      if (!existsSync(file)) throw new Error(`file not found: ${file}`);
      let sessionId = basename(file, ".jsonl");
      let cwd: string | undefined;
      const pending: { ev: UsageEvent; responseId: string | undefined; entryId: string }[] = [];
      for (const rec of readJsonl(file)) {
        if (rec.type === "session") {
          sessionId = asString(rec.id) ?? sessionId;
          cwd = asString(rec.cwd) ?? cwd;
          continue;
        }
        if (rec.type !== "message") continue;
        const message = asRecord(rec.message);
        if (!message || message.role !== "assistant") continue;
        const counts = asRecord(message.usage);
        if (!counts && (message.error || message.errorMessage || message.model === "<synthetic>" ||
          !["stop", "length", "toolUse"].includes(asString(message.stopReason) ?? ""))) continue;
        const usage = counts ?? {};
        pending.push({ responseId: asString(message.responseId), entryId: asString(rec.id) ?? `line${pending.length}`, ev: {
          ...base(ctx, sessionId),
          requestId: null,
          granularity: "request",
          ts: toIso(rec.timestamp) ?? toIso(message.timestamp) ?? null,
          provider: asString(message.provider) ?? null,
          model: asString(message.model) ?? null,
          ...(!asString(message.responseId) && { synthetic: true, copyId: contentEvidence(message.content) }),
          input: n(usage.input),
          output: n(usage.output),
          cacheRead: n(usage.cacheRead),
          cacheWrite: n(usage.cacheWrite),
          cacheWrite1h: 0,
          reasoning: 0,
          measuredUsd: measured(asRecord(usage.cost)?.total),
          ...tokenFallback(usage.totalTokens, usage.input, usage.output, usage.cacheRead, usage.cacheWrite),
        } });
      }
      const identity = projectOf(cwd);
      // responseId is provider-global; an entry id is unique only inside one session file.
      for (const p of pending) Object.assign(p.ev, identity, { sessionId, requestId: p.responseId ?? `${sessionId}#${p.entryId}` });
      markCopies(pending.map(p => p.ev));
      for (const p of pending) acc.push(p.ev);
    } catch (error) {
      acc.fail(`${file}: ${(error as Error).message}`);
    }
  }
  return acc.result();
}

// ---------------------------------------------------------------- antigravity (agy)

const SID_RE = /^[a-f0-9-]{32,36}$/;

/** Provider from a model name (agy runs several vendors' models). */
export function providerFromModel(model: string | null): string | null {
  if (!model) return null;
  const m = model.toLowerCase();
  if (m.includes("gemini")) return "google";
  if (m.includes("claude")) return "anthropic";
  if (m.includes("gpt") || /(^|[^a-z])o\d/.test(m)) return "openai";
  return null;
}

/** conversation_id -> path of its first workspace URI. Missing / bad DB -> empty map. */
export function agyProjects(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const path = join(root, "conversation_summaries.db");
  if (!existsSync(path)) return out;
  let db: Database | null = null;
  try {
    db = new Database(path, { readonly: true });
    for (const r of db.query<{ conversation_id: string; workspace_uris: string }, []>("SELECT conversation_id, workspace_uris FROM conversation_summaries").all()) {
      try {
        const first = (JSON.parse(r.workspace_uris) as unknown[])[0];
        if (typeof first !== "string") continue;
        const name = decodeURIComponent(new URL(first).pathname);
        if (name) out.set(r.conversation_id, name);
      } catch {
        // unparsable URI list
      }
    }
  } catch (error) {
    process.stderr.write(`oas usage: ${path}: ${(error as Error).message.split("\n")[0]}\n`);
  } finally {
    db?.close();
  }
  return out;
}

/** One request event per agy step (`<root>/brain/<sid>/.system_generated/logs/transcript_full.jsonl`, else transcript.jsonl). */
export function extractAntigravityUsage(root: string, ctx: ExtractCtx): ExtractResult {
  const acc = new Acc(ctx);
  let sids: string[];
  try {
    sids = readdirSync(join(root, "brain")).filter((d) => SID_RE.test(d)).sort();
  } catch (error) {
    acc.fail(`${root}: ${(error as Error).message}`);
    return acc.result();
  }
  const projects = agyProjects(root);
  for (const sid of sids) {
    const logs = join(root, "brain", sid, ".system_generated", "logs");
    const file = [join(logs, "transcript_full.jsonl"), join(logs, "transcript.jsonl")].find((f) => existsSync(f));
    if (!file || !touchedSince(file, ctx.window.since)) continue;
    try {
      const steps = new Map<string, UsageEvent[]>();
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (!/"(?:input|output|cache_read|cache_write|total)_tokens"/.test(line)) continue;
        let rec: Record<string, unknown>;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }
        const step = rec.step_index;
        if (typeof step !== "number" && typeof step !== "string") continue;
        if (!["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "total_tokens"].some(k => k in rec)) continue;
        const model = asString(rec.model) ?? null;
        const ev: UsageEvent = {
          ...base(ctx, sid),
          requestId: asString(rec.response_id) ?? `${sid}#${step}`,
          ...(!asString(rec.response_id) && { synthetic: true, copyId: contentEvidence(rec.content ?? rec.text ?? rec.response) }),
          granularity: "request",
          ts: toIso(rec.created_at) ?? null,
          provider: providerFromModel(model),
          model,
          ...projectOf(projects.get(sid)),
          input: n(rec.input_tokens),
          output: n(rec.output_tokens),
          cacheRead: n(rec.cache_read_tokens),
          cacheWrite: n(rec.cache_write_tokens),
          cacheWrite1h: 0,
          reasoning: 0,
          ...tokenFallback(rec.total_tokens, rec.input_tokens, rec.output_tokens, rec.cache_read_tokens, rec.cache_write_tokens),
        };
        const key = asString(rec.response_id) ?? String(step);
        const list = steps.get(key);
        if (list) list.push(ev);
        else steps.set(key, [ev]);
      }
      markCopies([...steps.values()].map(list => list[list.length - 1]));
      for (const list of steps.values()) {
        for (const ev of list.slice(0, -1)) acc.superseded(ev);
        acc.push(list[list.length - 1]);
      }
    } catch (error) {
      acc.fail(`${file}: ${(error as Error).message}`);
    }
  }
  return acc.result();
}

// ---------------------------------------------------------------- gemini CLI

/** One request event per chat message with `tokens` (`<root>/<project>/chats/*.json` or `*.jsonl`). */
export function extractGeminiUsage(root: string, ctx: ExtractCtx): ExtractResult {
  const acc = new Acc(ctx);
  let projects: string[];
  try {
    projects = readdirSync(root).sort();
  } catch (error) {
    acc.fail(`${root}: ${(error as Error).message}`);
    return acc.result();
  }
  for (const project of projects) {
    const chats = join(root, project, "chats");
    let files: string[] = [];
    try {
      files = readdirSync(chats).filter((f) => f.endsWith(".json") || f.endsWith(".jsonl")).sort();
    } catch {
      continue;
    }
    for (const name of files) {
      const file = join(chats, name);
      if (!touchedSince(file, ctx.window.since)) continue;
      try {
        let sessionId = name.replace(/\.jsonl?$/, "");
        let messages: unknown[] = [];
        const text = readFileSync(file, "utf8");
        if (name.endsWith(".jsonl")) {
          const lines = text.split("\n").filter((l) => l.trim());
          const header = lines.length ? JSON.parse(lines[0]) : {};
          sessionId = asString(header.sessionId) ?? sessionId;
          messages = lines.slice(1).map((l) => {
            try {
              return JSON.parse(l);
            } catch {
              return null;
            }
          });
        } else {
          const doc = JSON.parse(text);
          sessionId = asString(doc.sessionId) ?? sessionId;
          messages = Array.isArray(doc.messages) ? doc.messages : [];
        }
        const turns: UsageEvent[] = [];
        messages.forEach((raw, i) => {
          const m = asRecord(raw);
          const t = asRecord(m?.tokens);
          if (!m || !t) return;
          const cached = n(t.cached);
          const id = asString(m.responseId) ?? asString(m.id);
          turns.push({
            ...base(ctx, sessionId),
            ...(!id && { synthetic: true, copyId: contentEvidence(m.content ?? m.text) }),
            requestId: id ?? `${sessionId}#${i}`,
            granularity: "request",
            ts: toIso(m.timestamp) ?? null,
            provider: "google",
            model: asString(m.model) ?? null,
            project,
            input: nonNeg(n(t.input) - cached + n(t.tool)),
            output: n(t.output),
            reasoning: n(t.thoughts),
            cacheRead: cached,
            cacheWrite: 0,
            cacheWrite1h: 0,
            ...tokenFallback(t.total, t.input, t.output, t.tool, t.thoughts, t.cached),
          });
        });
        markCopies(turns);
        for (const turn of turns) acc.push(turn);
      } catch (error) {
        acc.fail(`${file}: ${(error as Error).message}`);
      }
    }
  }
  return acc.result();
}

// ---------------------------------------------------------------- fallback

/** Session-level events from `oas stats` rows (agents without getUsage). totalOnly only when no token kinds. */
export function statsRowsToUsage(rows: AdapterSessionStats[], ctx: ExtractCtx): ExtractResult {
  const acc = new Acc(ctx);
  for (const row of rows) {
    const t = row.tokens;
    const kinds = !!t && [t.in, t.out, t.cacheRead, t.cacheWrite].some((v) => v !== null && v !== undefined);
    acc.push({
      ...base(ctx, row.id),
      requestId: null,
      granularity: "session",
      startedAt: row.started,
      ts: row.ended ?? row.started ?? null,
      model: row.model,
      project: row.project,
      ...(row.projectId && { projectId: row.projectId }),
      input: kinds ? (t!.in ?? 0) : null,
      output: kinds ? (t!.out ?? 0) : null,
      cacheRead: kinds ? (t!.cacheRead ?? 0) : null,
      cacheWrite: kinds ? (t!.cacheWrite ?? 0) : null,
      cacheWrite1h: kinds ? 0 : null,
      reasoning: kinds ? 0 : null,
      totalOnly: kinds ? null : (t?.total ?? null),
    });
  }
  return acc.result();
}

