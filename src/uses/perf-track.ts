/** One transcript as facts -> load steps and list sums (R3-R5, R11, R13). Pure. */
import type { Fact, ThreadMeta, ThreadPerf } from "./perf-types";

/** `foreign` = request ids that another file owns (R11). */
export function trackThread(_meta: ThreadMeta, _facts: Fact[], _foreign: ReadonlySet<string>): ThreadPerf {
  throw new Error("not implemented");
}
