/**
 * RED T1: `trackThread` of src/uses/perf-track.ts (pure): facts of one transcript -> load steps and list sums
 * (R3-R5, R11, R13). All numbers by hand; `t(s)` = s seconds after 2026-12-20T10:00:00Z.
 */
import { describe, expect, test } from "bun:test";
import type { LoadStep, ThreadPerf } from "../../src/uses/perf-types";
import {
  META, call, compact, ctx, inline, input, item, list, request, result, saved, search, t, track,
} from "./perf-fixtures";

const byName = (perf: ThreadPerf, name: string): LoadStep => {
  const found = perf.steps.filter((s) => s.name === name);
  expect(found.length).toBe(1);
  return found[0];
};
const ZERO = { lines: 0, chars: 0, carried: 0 };

/** Request A: Read(cmd x) answers after 8 s, Bash(cmd y) after 9 s, a third call after 20 s. Then request B. */
const example = [
  input(0),
  request("A", 2),
  ctx("A", 1000),
  call("c1", "A", item("x", "cmd", "file")),
  call("c2", "A", item("y", "cmd", "file")),
  call("c3", "A"),
  ...result("c1", 8, 400),
  ...result("c2", 9, 800),
  ...result("c3", 20, 10),
  request("B", 22),
];

describe("steps", () => {
  test("R3/R4 example: each step has its own wait and a third of the request", async () => {
    const perf = await track(example);
    expect(perf.steps.length).toBe(2);
    expect(byName(perf, "x")).toEqual({
      agent: "claude", alias: "main", sessionId: "s1", thread: "th1",
      request: "A", ts: t(0), target: "item", kind: "cmd", name: "x", route: "file",
      waitMs: 8000, // t(8) - t(0)
      share: 1 / 3, // 3 tool calls in A x 1 target
      calls: 1,
      chars: 400,
      ctx: 1000,
      after: 0, // B is the first request that got the text; nothing after it
    });
    expect([byName(perf, "y").waitMs, byName(perf, "y").share, byName(perf, "y").chars]).toEqual([9000, 1 / 3, 800]);
    expect([perf.requests, perf.day, perf.listed]).toEqual([2, "2026-12-20", false]);
  });

  test("2 targets in one call: calls 1/2, share 1/(calls of the request x 2), text split", async () => {
    const perf = await track([
      input(0), request("A", 1),
      call("c1", "A", item("x"), item("y")),
      call("c2", "A"),
      ...result("c1", 3, 1000),
      ...result("c2", 4, 1),
    ]);
    for (const name of ["x", "y"]) {
      const step = byName(perf, name);
      expect([step.calls, step.share, step.chars, step.waitMs]).toEqual([0.5, 0.25, 500, 3000]); // share = 1/(2x2)
    }
  });

  test("a request id that comes again is one request; its wait starts at the input before it", async () => {
    // claude runs a tool while the answer still streams: result c1 lies between the two blocks of request A
    const perf = await track([
      input(0), request("A", 2), call("c1", "A", item("x")), ...result("c1", 3, 100),
      request("A", 4), call("c2", "A", item("y")), ...result("c2", 5, 100),
      request("B", 7),
    ]);
    expect(perf.requests).toBe(2);
    expect([byName(perf, "x").waitMs, byName(perf, "y").waitMs]).toEqual([3000, 5000]); // both from t(0)
    expect([byName(perf, "x").share, byName(perf, "y").share]).toEqual([0.5, 0.5]);
    expect([byName(perf, "x").ts, byName(perf, "y").ts]).toEqual([t(0), t(0)]);
  });

  test("result missing -> wait and text not measured (null), the call still counts", async () => {
    const step = byName(await track([input(0), request("A", 1), call("c1", "A", item("x"))]), "x");
    expect([step.waitMs, step.chars, step.share, step.calls]).toEqual([null, null, 1, 1]);
  });

  test("R3: a wait of exactly 10 minutes is measured; over 10 minutes is null and the text stays", async () => {
    const at600 = await track([input(0), request("A", 1), call("c1", "A", item("x")), ...result("c1", 600, 40)]);
    expect(byName(at600, "x").waitMs).toBe(600_000);
    const over = await track([input(0), request("A", 1), call("c1", "A", item("x")), ...result("c1", 600.001, 40)]);
    expect([byName(over, "x").waitMs, byName(over, "x").chars]).toEqual([null, 40]);
  });

  test("context of the request may come after its calls and results (codex)", async () => {
    const perf = await track([input(0), request("A", 1), call("c1", "A", item("x")), ...result("c1", 2, 40), ctx("A", 15000)]);
    expect(byName(perf, "x").ctx).toBe(15000);
    const none = await track([input(0), request("A", 1), call("c1", "A", item("x")), ...result("c1", 2, 40)]);
    expect(byName(none, "x").ctx).toBeNull();
  });

  test("claude Skill body replaces the size of the result, not the wait", async () => {
    const perf = await track([
      input(0), request("A", 1), call("c1", "A", item("debugging", "any")), ...result("c1", 2, 30),
      { t: "body", id: "c1", chars: 4000 }, input(2.5),
      request("B", 4),
    ]);
    expect([byName(perf, "debugging").chars, byName(perf, "debugging").waitMs]).toEqual([4000, 2000]);
  });

  test("a search is a step of its own target", async () => {
    const perf = await track([input(0), request("A", 1), call("c1", "A", search()), ...result("c1", 2, 90)]);
    expect(perf.steps.map((s) => [s.target, s.name, s.chars, s.waitMs])).toEqual([["search", "", 90, 2000]]);
  });
});

describe("after (R1)", () => {
  const head = [input(0), request("A", 1), call("c1", "A", item("x")), ...result("c1", 2, 40)];

  test("R1: requests after the first one that got the text", async () => {
    const perf = await track([...head, request("B", 3), request("C", 4), request("D", 5)]);
    expect(byName(perf, "x").after).toBe(2); // B gets it; C and D send it again
  });

  test("R1: the count ends at the next compaction", async () => {
    const perf = await track([...head, request("B", 3), request("C", 4), compact, request("D", 5), request("E", 6)]);
    expect(byName(perf, "x").after).toBe(1); // only C
  });
});

describe("R5 text that was already there", () => {
  const facts = [
    inline(0, "spb-plan", 2000), input(0),
    request("A", 2), ctx("A", 5000), call("c1", "A", item("spb-plan", "cmd", "file")), ...result("c1", 3, 2000),
    request("B", 5), request("C", 6),
  ];

  test("R5: an inline step has no request, wait, share or call", async () => {
    const step = (await track(facts)).steps.find((s) => s.route === "inline")!;
    expect(step).toEqual({
      agent: "claude", alias: "main", sessionId: "s1", thread: "th1",
      request: null, ts: t(0), target: "item", kind: "cmd", name: "spb-plan", route: "inline",
      waitMs: null, share: 0, calls: 0, chars: 2000, ctx: null,
      after: 2, // A gets it; B and C send it again
    });
  });

  test("R5: inline text followed by a file read of the same item -> 2 steps", async () => {
    const perf = await track(facts);
    expect(perf.steps.map((s) => s.route).sort()).toEqual(["file", "inline"]);
  });
});

describe("R13 saved output", () => {
  const path = "/nonexistent-oas/s/tool-results/a.txt";
  const first = [input(0), request("A", 1), call("c1", "A", item("x")), ...result("c1", 2, 500, path)];

  test("R13: the read of the saved result is a further step of that load", async () => {
    const perf = await track([...first, request("B", 5), call("c2", "B", saved(path)), ...result("c2", 6, 3000), request("C", 8)]);
    expect(perf.steps.map((s) => [s.target, s.kind, s.name, s.request, s.chars, s.waitMs, s.after])).toEqual([
      ["item", "cmd", "x", "A", 500, 2000, 1],
      ["item", "cmd", "x", "B", 3000, 4000, 0], // t(6) - t(2)
    ]);
  });

  test("R13: a saved file of no load is dropped", async () => {
    const perf = await track([
      ...first, request("B", 5), call("c2", "B", saved("/nonexistent-oas/s/tool-results/other.txt")), ...result("c2", 6, 9),
    ]);
    expect(perf.steps.map((s) => s.request)).toEqual(["A"]);
    expect(perf.requests).toBe(2);
  });
});

describe("thread sums (R2)", () => {
  const sent = list([3, 300], [2, 100], [5, 700]);

  test("R2: chars = every sending, carried = chars x the later requests", async () => {
    const perf = await track([sent, input(0), request("A", 1), request("B", 2), request("C", 3)]);
    expect([perf.listed, perf.requests]).toEqual([true, 3]);
    expect(perf.cmd).toEqual({ lines: 3, chars: 300, carried: 600 });
    expect(perf.ref).toEqual({ lines: 2, chars: 100, carried: 200 });
    expect(perf.skill).toEqual({ lines: 5, chars: 700, carried: 1400 });
  });

  test("R2: a list sent again after compaction counts again; carried stops at the compaction", async () => {
    const perf = await track([sent, input(0), request("A", 1), request("B", 2), compact, sent, request("C", 3), request("D", 4)]);
    expect(perf.cmd).toEqual({ lines: 6, chars: 600, carried: 600 }); // 300x1 (B) + 300x1 (D)
  });

  test("the day of a thread is the day it started", async () => {
    const perf = await track([input(14 * 3600 - 1), request("A", 14 * 3600 + 5)]); // 23:59:59 -> next day
    expect(perf.day).toBe("2026-12-20");
  });
});

describe("R11 copied requests", () => {
  const sent = list([3, 300], [0, 0], [0, 0]);
  const copy = [sent, input(0), request("F", 1), ctx("F", 100), call("c1", "F", item("x")), ...result("c1", 2, 40)];
  const own = [request("O", 5), call("c2", "O", item("y")), ...result("c2", 6, 80), request("P", 9)];

  test("R11: foreign requests, their calls, results and the lists before them are dropped", async () => {
    const perf = await track([...copy, ...own], ["F"]);
    expect(perf.steps.map((s) => [s.name, s.request, s.waitMs])).toEqual([["y", "O", 4000]]); // t(6) - t(2)
    expect([perf.requests, perf.listed]).toEqual([2, false]);
    expect(perf.cmd).toEqual(ZERO);
  });

  test("R11: a list sent after the copy, before an own request, stays", async () => {
    const perf = await track([...copy, list([1, 50], [0, 0], [0, 0]), ...own], ["F"]);
    expect(perf.listed).toBe(true);
    expect(perf.cmd).toEqual({ lines: 1, chars: 50, carried: 50 }); // O gets it, P sends it again
  });

  test("R11: a transcript whose requests are all owned elsewhere adds nothing", async () => {
    const perf = await track([inline(0, "z", 10), ...copy], ["F"]);
    expect(perf.steps).toEqual([]);
    expect([perf.requests, perf.listed, perf.day]).toEqual([0, false, null]);
    expect(perf.cmd).toEqual(ZERO);
  });

  test("the meta of the thread is on every step", async () => {
    const meta = { agent: "codex", alias: "other", sessionId: "s9", thread: "th9" };
    const perf = await track(example, [], meta);
    expect(perf.steps.map((s) => [s.agent, s.alias, s.sessionId, s.thread])).toEqual([
      ["codex", "other", "s9", "th9"],
      ["codex", "other", "s9", "th9"],
    ]);
    expect(META.thread).toBe("th1");
  });
});
