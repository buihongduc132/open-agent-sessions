/**
 * RED: plan Amendment A4 rules A4.1-A4.3: which paths are on a network disk, and the project name of a session.
 * Module: src/uses/mounts.ts. No path of this host is a mount point here: every mount lies under /nonexistent-oas.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { below, load, mountTable, sandbox, writeText } from "../fixtures";

let root: string;
let done: () => void;
beforeEach(() => ({ root, done } = sandbox()));
afterEach(() => done());

const O = "/nonexistent-oas";
const HOME = `${O}/home/u`;
const NET = `${O}/data/c4t`;
const WT = `${O}/data/worktrees`;

const fsError = (code: string) => Object.assign(new Error(code), { code });

/** A file system that exists only here: `links` are symlinks, `missing` do not exist, all else is a plain entry. */
function virtual(mounts: [string, string][] | null, links: Record<string, string> = {}, missing: string[] = []) {
  const calls: string[] = [];
  const io = {
    mounts: () => mounts && mountTable(mounts),
    lstat: (p: string) => {
      calls.push(p);
      if (missing.includes(p)) throw fsError("ENOENT");
      return { isSymbolicLink: () => p in links };
    },
    readlink: (p: string) => {
      calls.push(p);
      if (!(p in links)) throw fsError("EINVAL");
      return links[p];
    },
  };
  return { io, calls };
}
const network = async (path: string, io: unknown): Promise<boolean> => (await load("uses/mounts")).isNetworkPath(path, io);
const project = async (cwd: string | null | undefined, io: unknown): Promise<string | null> =>
  (await load("uses/mounts")).useProject(cwd, io);

describe("A4.1 isNetworkPath: mount types", () => {
  for (const type of ["nfs", "nfs4", "cifs", "smb3", "9p", "fuse.sshfs", "autofs"]) {
    test(`${type} is a network disk: the mount point and all below, with no file call there`, async () => {
      const { io, calls } = virtual([[NET, type]]);
      expect(await network(NET, io)).toBe(true);
      expect(await network(`${NET}/a/b.jsonl`, io)).toBe(true);
      expect(below(calls, NET)).toEqual([]);
    });
  }

  for (const type of ["ext4", "btrfs", "tmpfs", "overlay", "fuse.portal", "fuse.gvfsd-fuse"]) {
    test(`${type} is local`, async () => {
      expect(await network(`${NET}/a`, virtual([[NET, type]]).io)).toBe(false);
    });
  }

  const stacked: [string, string, boolean][] = [
    ["autofs", "nfs4", true],
    ["nfs4", "ext4", false],
    ["autofs", "ext4", false],
    ["ext4", "nfs4", true],
  ];
  for (const [first, later, want] of stacked) {
    test(`same mount point, ${first} then ${later}: the later one wins`, async () => {
      expect(await network(`${NET}/a`, virtual([[NET, first], [NET, later]]).io)).toBe(want);
    });
  }

  test("a mount point that is a string prefix but no path prefix does not count", async () => {
    const { io } = virtual([[NET, "nfs4"]]);
    for (const path of [`${NET}-x/f`, `${O}/data/c4`, `${O}/data`, `${HOME}/f`]) {
      expect([path, await network(path, io)]).toEqual([path, false]);
    }
  });

  test("a mount point with blanks is written `\\040`", async () => {
    const { io, calls } = virtual([[`${O}/mnt/my share`, "cifs"]]);
    expect(await network(`${O}/mnt/my share/x`, io)).toBe(true);
    expect(await network(`${O}/mnt/my/x`, io)).toBe(false);
    expect(below(calls, `${O}/mnt/my share`)).toEqual([]);
  });

  test("no readable mounts file -> every path is local", async () => {
    expect(await network(`${NET}/a`, virtual(null).io)).toBe(false);
  });

  test("a local path that does not exist is local", async () => {
    expect(await network(`${HOME}/gone/x`, virtual([[NET, "nfs4"]], {}, [`${HOME}/gone`, `${HOME}/gone/x`]).io)).toBe(false);
  });

  test("without `io` the real mount table is read: a temp dir is local", async () => {
    expect((await load("uses/mounts")).isNetworkPath(root)).toBe(false);
  });
});

describe("A4.1 isNetworkPath: symlinks are followed one component at a time", () => {
  const mounts: [string, string][] = [[NET, "nfs4"], [WT, "autofs"]];
  const cases: [string, Record<string, string>, string, boolean][] = [
    ["absolute link", { [`${HOME}/store`]: `${NET}/store` }, `${HOME}/store`, true],
    ["below an absolute link", { [`${HOME}/store`]: `${NET}/store` }, `${HOME}/store/sessions/a.jsonl`, true],
    ["relative link", { [`${HOME}/rel`]: "../../data/c4t/x" }, `${HOME}/rel/y`, true],
    ["link higher up in the path", { [`${HOME}/.pi`]: `${NET}/agents/pi` }, `${HOME}/.pi/agent/sessions`, true],
    ["link to a link into an automount", { [`${HOME}/a`]: `${HOME}/b`, [`${HOME}/b`]: `${WT}/s` }, `${HOME}/a`, true],
    ["link under a network disk is not read", { [`${NET}/back`]: HOME }, `${NET}/back/f`, true],
    ["relative link to a local dir", { [`${HOME}/near`]: "sibling" }, `${HOME}/near/f`, false],
    ["symlink loop", { [`${HOME}/a`]: `${HOME}/b`, [`${HOME}/b`]: `${HOME}/a` }, `${HOME}/a/f`, false],
  ];
  for (const [name, links, path, want] of cases) {
    test(`${name} -> ${want ? "network" : "local"}`, async () => {
      const { io, calls } = virtual(mounts, links);
      expect(await network(path, io)).toBe(want);
      expect([...below(calls, NET), ...below(calls, WT)]).toEqual([]);
    });
  }
});

// Every test uses its own cwd: the memo of useProject lives as long as the module.
describe("A4.2 useProject: a cwd on a network disk is named from the path only", () => {
  const cases: [string, string][] = [
    [`${WT}/slack-board/wt1/src`, "slack-board"],
    [`${WT}/slack-board/wt2`, "slack-board"],
    [`${WT}/x`, "x"],
    [`${NET}/dev/worktrees/oas-skills/src/uses`, "oas-skills"],
    [`${NET}/dev/bhd/bhd-notes`, "bhd-notes"],
    [`${NET}/dev/bhd/cmd-pallet/`, "cmd-pallet"],
  ];
  for (const [cwd, want] of cases) {
    test(`${cwd.slice(O.length)} -> ${want}`, async () => {
      const { io, calls } = virtual([[NET, "nfs4"], [WT, "autofs"]]);
      expect(await project(cwd, io)).toBe(want);
      expect([...below(calls, NET), ...below(calls, WT)]).toEqual([]);
    });
  }

  test("no cwd -> null", async () => {
    const { io } = virtual([[NET, "nfs4"]]);
    for (const cwd of [null, undefined, ""]) expect(await project(cwd, io)).toBeNull();
  });
});

/** Real file calls, recorded; the only network mount is one that no path here is on. */
function recorded() {
  const calls: string[] = [];
  const io = {
    mounts: () => mountTable([[NET, "nfs4"]]),
    lstat: (p: string) => (calls.push(p), lstatSync(p)),
    readlink: (p: string) => (calls.push(p), readlinkSync(p)),
  };
  return { io, calls };
}

describe("A4.2 useProject: a local cwd keeps the resolveProject result", () => {
  test("inside a git repo -> the repo name", async () => {
    const repo = join(root, "my-repo");
    writeText(join(repo, "src", "a.ts"), "export {};\n");
    expect(Bun.spawnSync(["git", "init", "-q", repo]).exitCode).toBe(0);
    const { resolveProject } = await load("stats/project");
    expect(await project(join(repo, "src"), recorded().io)).toBe("my-repo");
    expect(resolveProject(join(repo, "src"))).toBe("my-repo");
  });

  test("a local `worktrees` path gets no path rule", async () => {
    const dir = join(root, "worktrees", "a", "b");
    writeText(join(dir, ".keep"), "");
    expect(await project(dir, recorded().io)).toBe("b");
  });

  test("no readable mounts file -> local rule", async () => {
    expect(await project(`${O}/worktrees/unread/wt`, virtual(null).io)).toBe("wt");
  });
});

describe("A4.3 each cwd is resolved once", () => {
  for (const [name, cwd, want] of [
    ["network cwd", `${WT}/memo-repo/wt1`, "memo-repo"],
    ["local cwd", `${O}/plain/memo-dir`, "memo-dir"],
  ]) {
    test(`${name}: the second call makes no file call`, async () => {
      const { io, calls } = virtual([[WT, "autofs"]]);
      expect(await project(cwd, io)).toBe(want);
      const first = calls.length;
      expect(first).toBeGreaterThan(0);
      expect(await project(cwd, io)).toBe(want);
      expect(calls.length).toBe(first);
    });
  }
});
