/**
 * Plan Task 8 [U3]. Remote enrollment via the multi-machine ssh pull (always `--local-only`, G1).
 * BLOCKED on D (multi-machine) merged to main; shell exists so seams compile.
 */
import type { Config } from "../config/types";
import type { AdapterRegistry } from "../core/types";
import type { CollectResult } from "./types";

/**
 * Remote call = D pull of `<oas> stats --local-only --format rows`; success -> writeSnapshot;
 * failure / timeout / invalid JSON -> readSnapshot rows with state "stale" ("offline" + no rows when no snapshot)
 * plus one stderr line naming the host. Local host always "live".
 */
export async function collectAllStats(
  config: Config,
  registry: AdapterRegistry,
  opts: { localOnly?: boolean },
): Promise<CollectResult> {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard collectAllStats");
}
