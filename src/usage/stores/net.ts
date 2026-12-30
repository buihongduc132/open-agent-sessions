import type { AgentEntry, Config } from "../../config/types";
import type { MountIo } from "../../shared/mounts";
import type { OnNetwork } from "./discover";

export interface SkippedStore {
  agent: string;
  alias: string;
  netPath: string;
}

export function storePathOf(entry: AgentEntry, home: string, onNetwork: OnNetwork): string | null {
  throw new Error("not implemented");
}

export function splitNetworkStores(config: Config, home: string, io?: MountIo): { config: Config; skipped: SkippedStore[] } {
  throw new Error("not implemented");
}
