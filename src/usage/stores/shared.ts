import type { Config } from "../../config/types";
import type { MountIo } from "../../shared/mounts";
import type { UsagePayload } from "../types";

export function adoptSharedStores(payloads: UsagePayload[], read: (agents: Config["agents"]) => UsagePayload, io?: MountIo): UsagePayload[] {
  throw new Error("not implemented");
}
