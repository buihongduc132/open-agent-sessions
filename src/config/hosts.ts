import type { HostEntry } from "./types";

/** Default per-host timeout in seconds [G4]. */
export const DEFAULT_HOST_TIMEOUT_S = 120;

/** Name reserved for the machine running the command. */
export const LOCAL_HOST_NAME = "local";

/**
 * Validate the optional `hosts` list (oas-multi-machine Task 1, C9).
 * Returns undefined when `raw` is undefined or an empty list.
 * Throws Error naming `hosts[i]` for: non-mapping entry, empty/missing name|ssh|oas,
 * name "local", name equal to `hostName`, duplicate name, non-boolean enabled,
 * non-positive timeout_s. Applies defaults enabled=true, timeout_s=120.
 */
export function validateHosts(_raw: unknown, _hostName?: string): HostEntry[] | undefined {
  throw new Error("NOT_IMPLEMENTED: oas-multi-machine validateHosts");
}
