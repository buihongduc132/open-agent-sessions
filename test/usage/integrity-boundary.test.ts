// OAS-6 review regressions. All peer data and stores are local fixtures.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { NOT_READ, realIo } from "../../src/shared/mounts";
import * as common from "../../src/stats/extract/common";
import { clearProjectMemo, projectOf } from "../../src/stats/project";
import { clearProjectMemory, rememberProject } from "../../src/stats/project/memory";
import { collectFleetUsage, type FleetUsageOpts } from "../../src/usage/collect";
import { extractClaudeUsage } from "../../src/usage/extract";
import { mountTable } from "../uses/fixtures";
import { WINDOW, amt, claudeRec, ctx, ev, payload, piFile, src, tmp, touch, writeJsonl } from "./fixtures";

let root: string, done: () => void;
beforeEach(() => ({ root, done } = tmp()));
afterEach(() => {
  clearProjectMemo();
  clearProjectMemory();
  done();
});

for (const network of [false, true]) {
  test("G7 explicit ticket preserves repo-wt-feature on " + (network ? "NFS" : "local disk"), () => {
    const cwd = join(root, "worktrees", "OPS-413-repo-wt-feature");
    const io = { ...realIo, mounts: () => mountTable(network ? [[root, "nfs4"]] : []) };
    const result = projectOf(cwd, { io });
    expect(result.netCwd).toBe(network ? cwd : undefined);
    expect(result.project).toBe("repo-wt-feature");
  });
}

for (const flag of ["isApiErrorMessage", "<synthetic>", "isMeta", "stop_reason"]) {
  for (const usage of [{}, { input_tokens: 31, output_tokens: 11 }]) {
    test("G3 Claude ignores " + flag + " with usage " + JSON.stringify(usage), () => {
      const error = claudeRec({ session: "real", id: "invalid", input: 0, output: 0 });
      Object.assign(error.message as object, { usage });
      if (flag === "<synthetic>") Object.assign(error.message as object, { model: flag });
      else if (flag === "stop_reason") Object.assign(error.message as object, { stop_reason: "error" });
      else error[flag] = true;
      const file = touch(writeJsonl(join(root, "claude.jsonl"), [
        error, claudeRec({ session: "real", id: "answer", input: 5, output: 2 }),
      ]));
      const result = extractClaudeUsage([file], ctx("claude"));
      expect(result.source.failed).toBeNull();
      expect(result.source.raw).toEqual(amt(1, 7));
      expect(result.events.map(e => e.requestId)).toEqual(["answer"]);
      expect(result.requestSessions).toEqual(["claude|real"]);
    });
  }
}

async function owner(netCwd: string, sharedRoots: string[], netPath?: string) {
  const peer = payload("peer", {
    events: [ev({ host: "peer", input: 3, project: "peer-label", netCwd })],
    sources: [src("peer", "claude:main", { raw: amt(1, 3), shipped: amt(1, 3) })],
    requestSessions: ["claude|s1"],
  });
  if (netPath) peer.sources.push(src("peer", "pi:pi", { failed: NOT_READ, netPath }));
  const opts: FleetUsageOpts & { sharedRoots: string[] } = {
    sharedRoots, stateDir: join(root, "state"), quotaPath: join(root, "quota"),
    runRemote: async () => ({ exitCode: 0, stderr: "", stdout: JSON.stringify(peer) }),
  };
  const previous = process.env.OAS_NO_HOSTS;
  delete process.env.OAS_NO_HOSTS;
  try {
    const fleet = await collectFleetUsage({ host_name: "owner", agents: [], hosts: [
      { name: "peer", enabled: true, ssh: "peer", oas: "oas", timeout_s: 1 },
    ] }, { adapters: [] }, WINDOW, opts);
    expect(fleet.offline).toEqual([]);
    return fleet.payloads;
  } finally {
    if (previous === undefined) delete process.env.OAS_NO_HOSTS;
    else process.env.OAS_NO_HOSTS = previous;
  }
}

test("G5 owner recalls a missing checkout inside a shared root", async () => {
  const shared = join(root, "shared");
  mkdirSync(shared);
  const cwd = join(shared, "worktrees", "OPS-413");
  rememberProject(cwd, "saved-repo");
  const [, peer] = await owner(cwd, [shared]);
  expect(peer.events[0].netCwd).toBeUndefined();
  expect(peer.events[0].project).toBe("saved-repo");
});

for (const kind of ["allowed", "outside", "sibling prefix", "symlink escape", "empty allowlist"]) {
  test("G5 owner Git and store access with " + kind, async () => {
    const shared = join(root, "shared");
    mkdirSync(shared);
    const allowed = kind === "allowed";
    const target = kind === "sibling prefix" ? shared + "-private"
      : allowed || kind === "empty allowlist" ? shared : join(root, "private");
    const cwd = join(target, "owner-repo");
    mkdirSync(cwd, { recursive: true });
    expect(Bun.spawnSync(["git", "init", "-q", cwd]).exitCode).toBe(0);
    const file = piFile(join(target, "pi", "slug", "a.jsonl"), "shared-session",
      [{ id: "turn", input: 17, output: 6 }]);
    const hint = kind === "symlink escape" ? join(shared, "link") : target;
    if (hint !== target) symlinkSync(target, hint);
    const reads = spyOn(common, "readJsonl");
    const spawns = spyOn(Bun, "spawnSync");
    try {
      const [local, peer] = await owner(join(hint, "owner-repo"),
        kind === "empty allowlist" ? [] : [shared], join(hint, "pi"));
      const event = peer.events[0];
      expect({
        git: spawns.mock.calls.some(([cmd]) => Array.isArray(cmd) && cmd[0] === "git" && cmd.includes(cwd)),
        read: reads.mock.calls.some(([path]) => path === file),
        project: event.project, identity: Boolean(event.projectId), hint: event.netCwd,
        adopted: local.events.map(e => e.sessionId), failed: Boolean(peer.sources[1].failed),
      }).toEqual({
        git: allowed, read: allowed, project: allowed ? "owner-repo" : "peer-label",
        identity: allowed, hint: undefined, adopted: allowed ? ["shared-session"] : [], failed: !allowed,
      });
    } finally {
      spawns.mockRestore();
      reads.mockRestore();
    }
  });
}
