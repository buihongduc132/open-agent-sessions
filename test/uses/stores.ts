/**
 * One invented session store per harness, plus the Slack app ledger. No tests here.
 * Each seed returns the StoreRef of what it wrote; noise records use names that start with `noise`.
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { StoreRef } from "../../src/uses/types";
import {
  LEAK, at, writeText, writeJsonl, touch, skillPath, cmdPath, markerBlock,
} from "./fixtures";

// ------------------------------------------------------------------ claude
export const CLAUDE_CWD = "/nonexistent-oas/proj-alpha";
export const CLAUDE_SID = "c1a0de00-0000-4000-8000-000000000001";

let uid = 0;
const nextUid = (): string => `00000000-0000-4000-8000-${String(++uid).padStart(12, "0")}`;

const claudeBase = (sessionId: string, timestamp: string) => ({
  parentUuid: null,
  isSidechain: false,
  uuid: nextUid(),
  timestamp,
  userType: "external",
  entrypoint: "cli",
  cwd: CLAUDE_CWD,
  sessionId,
  version: "2.1.0",
  gitBranch: "main",
});

export function claudeUser(sid: string, ts: string, content: unknown, over: Record<string, unknown> = {}) {
  return { ...claudeBase(sid, ts), promptId: "prompt-1", type: "user", message: { role: "user", content }, ...over };
}

export function claudeAssistant(sid: string, ts: string, block: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return {
    ...claudeBase(sid, ts),
    type: "assistant",
    message: { model: "claude-test", id: nextUid(), type: "message", role: "assistant", content: [block] },
    ...over,
  };
}

export const claudeTool = (sid: string, ts: string, name: string, input: unknown, over: Record<string, unknown> = {}) =>
  claudeAssistant(sid, ts, { type: "tool_use", id: nextUid(), name, input, caller: { type: "direct" } }, over);

export const claudeAttachment = (sid: string, ts: string, attachment: Record<string, unknown>) => ({
  ...claudeBase(sid, ts),
  type: "attachment",
  attachment,
});

export const claudeHook = (sid: string, ts: string, text: string) =>
  claudeAttachment(sid, ts, {
    type: "hook_additional_context",
    content: [text],
    hookName: "UserPromptSubmit",
    toolUseID: "hook-1",
    hookEvent: "UserPromptSubmit",
  });

export const slashCommand = (name: string, args = ""): string =>
  `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`;

export const historyEntry = (sessionId: string, iso: string, display: string) => ({
  display,
  pastedContents: {},
  timestamp: Date.parse(iso),
  project: CLAUDE_CWD,
  sessionId,
});

export const claudeProjectDir = (root: string): string => join(root, "-nonexistent-oas-proj-alpha");

/** Records that look like a use and are none (D7). Every name in them starts with `noise`. */
export function claudeNoise(sid: string): unknown[] {
  const bait = ":cmd-pallet-noise-emoji: skill/noise-slash";
  return [
    claudeAttachment(sid, at(30), {
      type: "skill_listing",
      content: `- noise-listed: ${skillPath("noise-listed")}\n${bait}`,
      skillCount: 1,
      isInitial: true,
      names: ["noise-listed"],
    }),
    claudeAttachment(sid, at(30, 1), {
      type: "instructions",
      files: [{ path: "/nonexistent-oas/AGENTS.md", type: "User", content: `${bait}\ncat ${skillPath("noise-agents")}` }],
    }),
    claudeAttachment(sid, at(30, 2), { type: "prompt_snapshot", systemPrompt: [markerBlock("noise-system", cmdPath("noise-system"))] }),
    claudeUser(sid, at(31), [{ type: "tool_result", tool_use_id: "t1", content: markerBlock("noise-output", cmdPath("noise-output")) }]),
    claudeUser(sid, at(32), [{ type: "text", text: `${bait}\n/noise-meta` }], { isMeta: true }),
    claudeUser(sid, at(33), `Sub-agent brief: ${bait}`, { isSidechain: true }),
    claudeAssistant(sid, at(34), { type: "text", text: `${bait} read ${skillPath("noise-said")}` }),
  ];
}

/**
 * claude store `<home>/.claude-clipwx/projects`: one session with typed (slash command + hook marker),
 * called, read, a sidechain call, and noise. File mtimes lie inside the window.
 */
export function seedClaude(home: string, alias = "clipwx"): StoreRef {
  const dir = alias === "main" ? ".claude" : `.claude-${alias}`;
  const root = join(home, dir, "projects");
  const sid = CLAUDE_SID;
  const file = writeJsonl(join(claudeProjectDir(root), `${sid}.jsonl`), [
    claudeUser(sid, at(0), slashCommand("spb-plan", LEAK)),
    claudeHook(sid, at(1), markerBlock("escalate-context", cmdPath("escalate-context"), ":cmd-pallet-escalate:")),
    claudeTool(sid, at(2), "Skill", { skill: "debugging" }),
    claudeTool(sid, at(3), "Read", { file_path: skillPath("abw") }),
    ...claudeNoise(sid),
  ]);
  touch(file, at(40));
  const side = writeJsonl(join(claudeProjectDir(root), sid, "subagents", "agent-a1.jsonl"), [
    claudeUser(sid, at(4), "Brief: run :cmd-pallet-noise-brief:", { isSidechain: true, agentId: "a1" }),
    claudeTool(sid, at(5), "mcp__cmd-pallet__cmd_get", { name: "abw-remote" }, { isSidechain: true, agentId: "a1" }),
  ]);
  touch(side, at(40));
  return { agent: "claude", alias, root };
}

// ------------------------------------------------------------------ codex
export const CODEX_SID = "01a2a000-0000-7000-8000-00000000c0de";
const CODEX_CWD = "/nonexistent-oas/proj-codex";

export const codexLine = (timestamp: string, type: string, payload: Record<string, unknown>) => ({
  timestamp,
  ordinal: 0,
  type,
  payload,
});

const codexMsg = (ts: string, role: string, text: string) =>
  codexLine(ts, "response_item", {
    type: "message",
    id: nextUid(),
    role,
    content: [{ type: role === "assistant" ? "output_text" : "input_text", text }],
  });

export function seedCodex(home: string): StoreRef {
  const root = join(home, ".codex", "sessions");
  const bait = ":cmd-pallet-noise-emoji:";
  const file = writeJsonl(join(root, "2026", "12", "20", `rollout-2026-12-20T10-00-00-${CODEX_SID}.jsonl`), [
    codexLine(at(0), "session_meta", { id: CODEX_SID, session_id: CODEX_SID, timestamp: at(0), cwd: CODEX_CWD, originator: "codex_cli_rs" }),
    codexLine(at(0, 1), "world_state", { full: true, state: { host_skills: { body: `- noise-listed ${skillPath("noise-listed")}` } } }),
    codexMsg(at(0, 2), "user", `# AGENTS.md instructions for /x\n${bait}`),
    codexMsg(at(0, 3), "user", `<environment_context>\n${bait}\n</environment_context>`),
    codexMsg(at(0, 4), "developer", `Skills: noise-dev (${skillPath("noise-dev")}) ${bait}`),
    codexMsg(at(1), "developer", markerBlock("escalate-context", cmdPath("escalate-context"), ":cmd-pallet-escalate:")),
    codexMsg(at(2), "user", `:cli-skill-abw: ${LEAK}`),
    codexLine(at(3), "response_item", {
      type: "function_call",
      id: nextUid(),
      call_id: "call-1",
      name: "exec_command",
      arguments: JSON.stringify({ cmd: `cat ${cmdPath("codex-cmd")}` }),
    }),
    codexLine(at(4), "response_item", {
      type: "custom_tool_call",
      id: nextUid(),
      call_id: "call-2",
      status: "completed",
      name: "exec",
      input: `const r = await tools.exec_command({cmd:"sed -n 1,80p ${skillPath("debugging")}"});\ntext(r.output);`,
    }),
    codexLine(at(5), "response_item", { type: "custom_tool_call_output", call_id: "call-2", output: `cat ${skillPath("noise-out")} ${bait}` }),
    codexLine(at(6), "response_item", { type: "function_call_output", call_id: "call-1", output: markerBlock("noise-out2", cmdPath("noise-out2")) }),
    codexLine(at(7), "response_item", {
      type: "function_call",
      id: nextUid(),
      call_id: "call-3",
      name: "spawn_agent",
      arguments: JSON.stringify({ task_name: "t", message: `cat ${skillPath("noise-brief")} ${bait}` }),
    }),
    codexMsg(at(8), "assistant", `${bait} ${skillPath("noise-said")}`),
    codexLine(at(9), "event_msg", { type: "user_message", message: bait }),
  ]);
  touch(file, at(40));
  return { agent: "codex", alias: "main", root };
}

// ------------------------------------------------------------------ antigravity
export const AGY_SID = "a9000000-0000-4000-8000-0000000000a9";

const agyStep = (step: number, ts: string, source: string, type: string, extra: Record<string, unknown>) => ({
  step_index: step,
  source,
  type,
  status: "DONE",
  created_at: ts,
  ...extra,
});

export function seedAgy(home: string): StoreRef {
  const root = join(home, ".gemini", "antigravity-cli");
  const logs = join(root, "brain", AGY_SID, ".system_generated", "logs");
  const bait = ":cmd-pallet-noise-emoji:";
  const file = writeJsonl(join(logs, "transcript_full.jsonl"), [
    agyStep(0, at(0), "USER_EXPLICIT", "USER_INPUT", { content: `<USER_REQUEST>\n/spb-plan ${LEAK}\n</USER_REQUEST>` }),
    agyStep(1, at(1), "SYSTEM_SDK", "SYSTEM_MESSAGE", { content: markerBlock("escalate-context", cmdPath("escalate-context"), ":cmd-pallet-escalate:") }),
    agyStep(2, at(2), "MODEL", "PLANNER_RESPONSE", {
      thinking: `${bait} cat ${skillPath("noise-think")}`,
      tool_calls: [{ name: "read_file", args: { Path: skillPath("abw") } }],
    }),
    agyStep(3, at(3), "MODEL", "PLANNER_RESPONSE", {
      tool_calls: [{ name: "run_command", args: { CommandLine: `head -40 ${skillPath("debugging")}`, WaitMsBeforeAsync: 500 } }],
    }),
    agyStep(4, at(4), "MODEL", "PLANNER_RESPONSE", {
      tool_calls: [{ name: "call_mcp_tool", args: { ServerName: "cmd-pallet", ToolName: "cmd_get", Arguments: { name: "abw-remote" } } }],
    }),
    agyStep(5, at(5), "MODEL", "GENERIC", { content: markerBlock("noise-output", cmdPath("noise-output")) }),
    agyStep(6, at(6), "MODEL", "PLANNER_RESPONSE", {
      tool_calls: [{ name: "invoke_subagent", args: { Role: "r", TypeName: "t", Prompt: `cat ${skillPath("noise-brief")} ${bait}` } }],
    }),
  ]);
  touch(file, at(40));
  // The short transcript beside it is not a B5 store.
  touch(
    writeJsonl(join(logs, "transcript.jsonl"), [
      agyStep(0, at(7), "MODEL", "PLANNER_RESPONSE", { tool_calls: [{ name: "read_file", args: { Path: skillPath("noise-short") } }] }),
    ]),
    at(40),
  );
  return { agent: "antigravity", alias: "antigravity-cli", root };
}

// ------------------------------------------------------------------ hermes
export const HERMES_SID = "20261220_100000_abc123";

export interface HermesMsg {
  session: string;
  role: "user" | "assistant" | "tool";
  ts: string;
  content?: string;
  calls?: [string, Record<string, unknown>][];
}

export function hermesDb(path: string, sessions: { id: string; systemPrompt?: string }[], msgs: HermesMsg[]): string {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, model TEXT, system_prompt TEXT, cwd TEXT,
    started_at REAL, ended_at REAL, title TEXT)`);
  db.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
    content TEXT, tool_call_id TEXT, tool_calls TEXT, tool_name TEXT, timestamp REAL NOT NULL)`);
  for (const s of sessions) {
    db.run("INSERT INTO sessions VALUES (?, 'cli', 'gpt-test', ?, '/nonexistent-oas/proj-delta', ?, NULL, ?)", [
      s.id, s.systemPrompt ?? "system", Date.parse(at(0)) / 1000, LEAK,
    ]);
  }
  for (const m of msgs) {
    const calls = m.calls?.map(([name, args]) => {
      const id = nextUid();
      return { id, call_id: id, type: "function", function: { name, arguments: JSON.stringify(args) } };
    });
    db.run("INSERT INTO messages (session_id, role, content, tool_calls, timestamp) VALUES (?, ?, ?, ?, ?)", [
      m.session, m.role, m.content ?? null, calls ? JSON.stringify(calls) : null, Date.parse(m.ts) / 1000,
    ]);
  }
  db.close();
  return path;
}

export function seedHermes(home: string): StoreRef {
  const bait = ":cmd-pallet-noise-emoji:";
  const sid = HERMES_SID;
  const root = hermesDb(
    join(home, ".hermes", "profiles", "coder", "state.db"),
    [{ id: sid, systemPrompt: `Available: skill/noise-system ${skillPath("noise-system")}` }],
    [
      { session: sid, role: "user", ts: at(0), content: `cmd-pallet/spb-plan ${LEAK}` },
      { session: sid, role: "assistant", ts: at(1), calls: [["skill_view", { name: "debugging" }]] },
      { session: sid, role: "tool", ts: at(1, 5), content: markerBlock("noise-output", cmdPath("noise-output")) },
      { session: sid, role: "assistant", ts: at(2), calls: [["read_file", { path: "/nonexistent-oas/.hermes/skills/devops/nomad/SKILL.md" }]] },
      { session: sid, role: "assistant", ts: at(3), calls: [["terminal", { command: `cat ${cmdPath("abw-remote")}`, timeout: 30 }]] },
      {
        session: sid,
        role: "assistant",
        ts: at(4),
        calls: [["patch", { mode: "replace", path: skillPath("edited-one"), old_string: `cat ${skillPath("noise-content")}`, new_string: "x" }]],
      },
      { session: sid, role: "assistant", ts: at(5), content: `${bait} ${skillPath("noise-said")}` },
    ],
  );
  return { agent: "hermes", alias: "hermes-coder", root };
}

// ------------------------------------------------------------------ zcode / opencode (message + part tables)
export interface PartMsg {
  role: "user" | "assistant";
  ts: string;
  parts: Record<string, unknown>[];
}

export const toolPart = (tool: string, input: Record<string, unknown>, output = "ok") => ({
  type: "tool",
  callID: nextUid(),
  tool,
  state: { status: "completed", input, output, title: tool },
});

export const textPart = (text: string) => ({ type: "text", text });

export function partsDb(path: string, session: string, directory: string, msgs: PartMsg[]): string {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec("CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT)");
  db.exec("CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER)");
  db.exec("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)");
  db.exec("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)");
  db.run("INSERT INTO session VALUES (?, NULL, ?, ?, ?, ?)", [session, directory, LEAK, Date.parse(at(0)), Date.parse(at(9))]);
  let n = 0;
  for (const m of msgs) {
    const id = `msg_${++n}`;
    const t = Date.parse(m.ts);
    db.run("INSERT INTO message VALUES (?, ?, ?, ?, ?)", [id, session, t, t, JSON.stringify({ role: m.role, time: { created: t } })]);
    for (const p of m.parts) {
      db.run("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)", [`prt_${++n}`, id, session, t, t, JSON.stringify(p)]);
    }
  }
  db.close();
  return path;
}

export const ZCODE_SID = "sess_zcode_1";

export function seedZcode(home: string): StoreRef {
  const bait = ":cmd-pallet-noise-emoji:";
  const root = partsDb(join(home, ".zcode", "cli", "db", "db.sqlite"), ZCODE_SID, "/nonexistent-oas/proj-zeta", [
    { role: "user", ts: at(0), parts: [textPart(`:cmd-pallet-spb-plan: ${LEAK}`)] },
    { role: "assistant", ts: at(1), parts: [toolPart("Skill", { skill: "debugging" })] },
    { role: "assistant", ts: at(2), parts: [toolPart("Read", { file_path: skillPath("abw") }, markerBlock("noise-output", cmdPath("noise-output")))] },
    { role: "assistant", ts: at(3), parts: [toolPart("Bash", { command: `cat ${cmdPath("abw-remote")}`, description: "read" })] },
    { role: "assistant", ts: at(4), parts: [toolPart("Edit", { file_path: skillPath("edited-one"), old_string: "a", new_string: "b" })] },
    { role: "assistant", ts: at(5), parts: [textPart(`${bait} ${skillPath("noise-said")}`)] },
  ]);
  return { agent: "zcode", alias: "main", root };
}

export const OPENCODE_SID = "ses_opencode_1";

export function seedOpencode(home: string): StoreRef {
  const bait = ":cmd-pallet-noise-emoji:";
  const root = partsDb(join(home, ".local", "share", "opencode", "opencode.db"), OPENCODE_SID, "/nonexistent-oas/proj-beta", [
    { role: "user", ts: at(0), parts: [textPart(`skill/abw ${LEAK}`)] },
    { role: "assistant", ts: at(1), parts: [toolPart("read", { filePath: skillPath("debugging") })] },
    { role: "assistant", ts: at(2), parts: [toolPart("bash", { command: `tail -20 ${cmdPath("abw-remote")}` })] },
    { role: "assistant", ts: at(3), parts: [textPart(`${bait} ${skillPath("noise-said")}`)] },
    { role: "assistant", ts: at(4), parts: [toolPart("grep", { pattern: bait, path: skillPath("noise-grep") }, markerBlock("noise-out", cmdPath("noise-out")))] },
    { role: "assistant", ts: at(5), parts: [toolPart("skill", { name: "nomad" })] },
  ]);
  return { agent: "opencode", alias: "main", root };
}

// ------------------------------------------------------------------ pi
export const PI_SID = "01a2a000-0000-7000-8000-000000000031";

const piMessage = (ts: string, message: Record<string, unknown>) => ({
  type: "message",
  id: nextUid(),
  parentId: null,
  timestamp: ts,
  message,
});

export function seedPi(home: string): StoreRef {
  const root = join(home, ".pi", "agent", "sessions");
  const bait = ":cmd-pallet-noise-emoji:";
  const call = (name: string, args: Record<string, unknown>) => ({ type: "toolCall", id: nextUid(), name, arguments: args });
  const file = writeJsonl(join(root, "--nonexistent-oas-proj-gamma--", `2026-12-20T10-00-00-000Z_${PI_SID}.jsonl`), [
    { type: "session", version: 3, id: PI_SID, timestamp: at(0), cwd: "/nonexistent-oas/proj-gamma" },
    piMessage(at(0, 1), {
      role: "system",
      content: `${bait}`,
      sections: { skills: `- noise-listed: ${skillPath("noise-listed")}` },
    }),
    piMessage(at(1), { role: "user", content: [{ type: "text", text: `:cmd-pallet-spb-plan: ${LEAK}` }] }),
    piMessage(at(2), { role: "assistant", content: [call("read", { path: skillPath("abw") })] }),
    piMessage(at(3), { role: "assistant", content: [call("bash", { command: `cat ${cmdPath("abw-remote")}` })] }),
    piMessage(at(4), { role: "assistant", content: [call("cmd_palette", { subaction: "run", name: "escalate-context" })] }),
    piMessage(at(5), { role: "assistant", content: [call("cmd_palette", { subaction: "list", query: "noise" })] }),
    piMessage(at(6), { role: "toolResult", content: [{ type: "text", text: markerBlock("noise-output", cmdPath("noise-output")) }] }),
    piMessage(at(7), { role: "assistant", content: [{ type: "text", text: `${bait} ${skillPath("noise-said")}` }] }),
    { type: "custom_message", id: nextUid(), parentId: null, timestamp: at(8), customType: "state", content: bait, display: false },
  ]);
  touch(file, at(40));
  return { agent: "pi", alias: "main", root };
}

// ------------------------------------------------------------------ grok
export const GROK_SID = "01a2a000-0000-7000-8000-00000000060c";
export const GROK_CREATED = "2026-12-20T09:00:00.000Z";

export const grokDir = (home: string, sid = GROK_SID): string =>
  join(home, ".grok", "sessions", encodeURIComponent("/nonexistent-oas/proj-eps"), sid);

export const grokCall = (name: string, args: Record<string, unknown>) => ({
  type: "assistant",
  content: "",
  model_id: "grok-test",
  tool_calls: [{ id: nextUid(), name, arguments: JSON.stringify(args) }],
});

export const grokUser = (text: string) => ({ type: "user", content: [{ type: "text", text }] });

export function writeGrokSummary(dir: string, createdAt = GROK_CREATED): void {
  writeText(
    join(dir, "summary.json"),
    JSON.stringify({ info: { id: dir.split("/").pop(), cwd: "/nonexistent-oas/proj-eps" }, created_at: createdAt, updated_at: createdAt, session_summary: LEAK }),
  );
}

export function seedGrok(home: string): StoreRef {
  const dir = grokDir(home);
  const bait = ":cmd-pallet-noise-emoji:";
  writeGrokSummary(dir);
  const file = writeJsonl(join(dir, "chat_history.jsonl"), [
    { type: "system", content: `${bait} ${skillPath("noise-system")}` },
    grokUser(`<user_info>\n${bait}\n</user_info>`),
    grokUser(`<user_query>\n/spb-plan ${LEAK}\n</user_query>`),
    grokCall("read_file", { target_file: skillPath("abw") }),
    grokCall("run_terminal_command", { command: `cat ${cmdPath("abw-remote")}`, description: "read" }),
    { type: "tool_result", tool_call_id: "x", content: markerBlock("noise-output", cmdPath("noise-output")) },
    grokCall("use_tool", { tool_name: "cmd-pallet__cmd_get", tool_input: { name: "escalate-context" } }),
    grokCall("use_tool", { tool_name: "cmd-pallet__cmd_list", tool_input: { filter: "noise-list" } }),
    grokCall("search_replace", { file_path: skillPath("edited-one"), old_string: `cat ${skillPath("noise-content")}`, new_string: "x" }),
    { type: "assistant", content: `${bait} ${skillPath("noise-said")}` },
  ]);
  touch(file, at(40));
  return { agent: "grok", alias: "main", root: join(home, ".grok", "sessions") };
}

// ------------------------------------------------------------------ Slack app ledger (session -> thread)
export function slackLinks(home: string, rows: [string, string, string][]): void {
  const path = join(home, ".local", "state", "app-cc", "ledger.sqlite3");
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec("CREATE TABLE turns (session_id TEXT, channel TEXT, thread_ts TEXT)");
  for (const r of rows) db.run("INSERT INTO turns VALUES (?, ?, ?)", r);
  db.close();
}
