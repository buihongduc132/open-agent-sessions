import type { HostEntry } from "./types";

/** Default per-host timeout in seconds [G4]. */
export const DEFAULT_HOST_TIMEOUT_S = 300;

/** Name reserved for the machine running the command. */
export const LOCAL_HOST_NAME = "local";

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(record: Record<string, unknown>, key: string, ctx: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${ctx}: ${key} must be a non-empty string`);
  }
  return value;
}

/**
 * Validate the optional `hosts` list (oas-multi-machine Task 1, C9).
 * Returns undefined when `raw` is undefined or an empty list.
 * Throws Error naming `hosts[i]` for: non-mapping entry, empty/missing name|ssh|oas,
 * name "local", name equal to `hostName`, duplicate name, non-boolean enabled,
 * non-positive timeout_s. Applies defaults enabled=true, timeout_s=DEFAULT_HOST_TIMEOUT_S.
 */
export function validateHosts(raw: unknown, hostName?: string): HostEntry[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(`Config validation error: "hosts" must be a list`);
  }
  if (raw.length === 0) return undefined;

  const entries: HostEntry[] = [];
  const seen = new Map<string, number>();

  raw.forEach((item, index) => {
    const ctx = `hosts[${index}]`;
    if (!isMapping(item)) {
      throw new Error(`${ctx}: host entry must be a mapping`);
    }
    const name = requireString(item, "name", ctx);
    const named = `${ctx} (${name})`;
    const ssh = requireString(item, "ssh", named);
    const oas = requireString(item, "oas", named);

    if (name === LOCAL_HOST_NAME) {
      throw new Error(`${named}: name "${LOCAL_HOST_NAME}" is reserved`);
    }
    if (hostName !== undefined && name === hostName) {
      throw new Error(`${named}: name equals host_name "${hostName}"`);
    }
    if (seen.has(name)) {
      throw new Error(`${named}: duplicate host name "${name}" (first seen at hosts[${seen.get(name)}])`);
    }
    seen.set(name, index);

    let enabled = true;
    if (Object.prototype.hasOwnProperty.call(item, "enabled")) {
      if (typeof item.enabled !== "boolean") {
        throw new Error(`${named}: enabled must be a boolean`);
      }
      enabled = item.enabled;
    }

    let timeout_s = DEFAULT_HOST_TIMEOUT_S;
    if (Object.prototype.hasOwnProperty.call(item, "timeout_s")) {
      const t = item.timeout_s;
      if (typeof t !== "number" || !Number.isFinite(t) || t <= 0) {
        throw new Error(`${named}: timeout_s must be a positive number`);
      }
      timeout_s = t;
    }

    entries.push({ name, ssh, oas, enabled, timeout_s });
  });

  return entries;
}
