/**
 * Plan Task 9 (G12). The ONLY reader of the OAS_DASH_PORT / OAS_DASH_HOST environment keys.
 */

export interface DashConfig {
  port: number;
  host: string;
}

/** Defaults 8797 / 127.0.0.1. Invalid port value -> throws an Error naming the key. */
export function getDashConfig(): DashConfig {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard getDashConfig");
}
