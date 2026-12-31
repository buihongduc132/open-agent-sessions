/** One transcript as facts -> load steps and list sums (R3-R5, R11, R13). Pure. */
import { MAX_WAIT_MS, type Fact, type ListSum, type LoadRef, type LoadStep, type ThreadMeta, type ThreadPerf } from "./perf-types";

type Call = Extract<Fact, { t: "call" }>;
type ListFact = Extract<Fact, { t: "list" }>;
type InlineFact = Extract<Fact, { t: "inline" }>;

interface Request { start: string }
/** When a text entered the context: the first request that got it is the one with index `from`, if before a compaction. */
interface Arrival { from: number; epoch: number }
interface Answer extends Arrival { ts: string; chars: number; saved: string | null }

const GROUPS = ["cmd", "ref", "skill"] as const;

/** What the facts say, without the requests of other files. */
function collect(facts: Fact[], foreign: ReadonlySet<string>) {
  const requests: Request[] = [];
  /** Compactions before each own request. */
  const epochs: number[] = [];
  const known = new Map<string, Request>();
  const calls: Call[] = [];
  const ofRequest = new Map<string, number>();
  const callIds = new Set<string>();
  const answers = new Map<string, Answer>();
  const contexts = new Map<string, number>();
  const lists: (Arrival & { fact: ListFact })[] = [];
  const inlines: (Arrival & { fact: InlineFact; order: number })[] = [];
  let waiting: (ListFact | InlineFact)[] = [];
  let epoch = 0;
  let lastInput: string | null = null;
  let firstSeen: string | null = null;
  let copied = false;
  const arrival = (): Arrival => ({ from: requests.length, epoch });

  for (const fact of facts) {
    switch (fact.t) {
      case "input":
        lastInput = fact.ts;
        firstSeen ??= fact.ts;
        break;
      case "list":
      case "inline":
        waiting.push(fact);
        break;
      case "compact":
        epoch++;
        break;
      case "request": {
        firstSeen ??= fact.ts;
        if (foreign.has(fact.id)) {
          waiting = []; // the copy holds these: lists and texts before a copied request belong to its owner
          copied = true;
          break;
        }
        if (known.has(fact.id)) break;
        for (const w of waiting) {
          const at = arrival();
          if (w.t === "list") lists.push({ ...at, fact: w });
          else inlines.push({ ...at, fact: w, order: calls.length });
        }
        waiting = [];
        const request = { start: lastInput ?? fact.ts };
        known.set(fact.id, request);
        requests.push(request);
        epochs.push(epoch);
        break;
      }
      case "ctx":
        contexts.set(fact.id, fact.tokens);
        break;
      case "call":
        if (foreign.has(fact.request) || !known.has(fact.request) || callIds.has(fact.id)) break;
        callIds.add(fact.id);
        calls.push(fact);
        ofRequest.set(fact.request, (ofRequest.get(fact.request) ?? 0) + 1);
        break;
      case "result":
        if (callIds.has(fact.id) && !answers.has(fact.id)) answers.set(fact.id, { ...arrival(), ts: fact.ts, chars: fact.chars, saved: fact.saved });
        break;
      case "body": {
        const answer = answers.get(fact.id);
        if (answer) answer.chars = fact.chars;
        break;
      }
    }
  }
  const day = requests.length ? (copied ? requests[0].start : firstSeen!).slice(0, 10) : null;
  return { requests, epochs, known, calls, ofRequest, answers, contexts, lists, inlines, day };
}

export function trackThread(meta: ThreadMeta, facts: Fact[], foreign: ReadonlySet<string>): ThreadPerf {
  const t = collect(facts, foreign);
  // requests per compaction epoch end here: the index after the last one
  const epochEnd = new Map<number, number>();
  t.epochs.forEach((e, i) => epochEnd.set(e, i + 1));
  /** Requests that send the text again: all that got it before the next compaction, without the first. */
  const after = (a: Arrival): number => Math.max(0, (epochEnd.get(a.epoch) ?? 0) - a.from - 1);

  const sums: Record<(typeof GROUPS)[number], ListSum> = {
    cmd: { lines: 0, chars: 0, carried: 0 },
    ref: { lines: 0, chars: 0, carried: 0 },
    skill: { lines: 0, chars: 0, carried: 0 },
  };
  for (const list of t.lists) {
    for (const group of GROUPS) {
      const size = list.fact[group];
      sums[group].lines += size.lines;
      sums[group].chars += size.chars;
      sums[group].carried += size.chars * after(list);
    }
  }

  const inlineStep = (i: (typeof t.inlines)[number]): LoadStep => ({
    ...meta, request: null, ts: i.fact.ts, target: "item", kind: i.fact.kind, name: i.fact.name, route: "inline",
    waitMs: null, share: 0, calls: 0, chars: i.fact.chars, ctx: null, after: after(i),
  });

  const steps: LoadStep[] = [];
  /** Saved result file -> the load that it is the output of. */
  const savedBy = new Map<string, LoadRef>();
  let nextInline = 0;
  t.calls.forEach((call, order) => {
    while (nextInline < t.inlines.length && t.inlines[nextInline].order <= order) steps.push(inlineStep(t.inlines[nextInline++]));
    const loads = call.loads.flatMap((load) => {
      if (load.target !== "saved") return [load];
      const of = savedBy.get(load.name);
      return of ? [{ ...of, route: load.route }] : [];
    });
    if (!loads.length) return;
    const answer = t.answers.get(call.id);
    if (answer?.saved) savedBy.set(answer.saved, loads.find((l) => l.target === "item") ?? loads[0]);
    const start = t.known.get(call.request)!.start;
    const wait = answer ? Math.max(0, Date.parse(answer.ts) - Date.parse(start)) : null;
    for (const load of loads) {
      steps.push({
        ...meta,
        request: call.request,
        ts: start,
        target: load.target as LoadStep["target"],
        kind: load.kind,
        name: load.name,
        route: load.route,
        waitMs: wait !== null && wait <= MAX_WAIT_MS ? wait : null,
        share: 1 / (t.ofRequest.get(call.request)! * loads.length),
        calls: 1 / loads.length,
        chars: answer ? answer.chars / loads.length : null,
        ctx: t.contexts.get(call.request) ?? null,
        after: answer ? after(answer) : 0,
      });
    }
  });
  while (nextInline < t.inlines.length) steps.push(inlineStep(t.inlines[nextInline++]));

  return { steps, day: t.day, requests: t.requests.length, listed: t.lists.length > 0, ...sums };
}
