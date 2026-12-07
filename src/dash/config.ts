/**
 * Plan Task 9 (G12). The ONLY reader of the OAS_DASH_PORT / OAS_DASH_HOST environment keys.
 */
import { DASH_DEFAULT_HOST, DASH_DEFAULT_PORT } from "./types";

export interface DashConfig {
  port: number;
  host: string;
}

/** Defaults 8797 / 127.0.0.1. Invalid port value -> throws an Error naming the key. */
export function getDashConfig(): DashConfig {
  const rawPort = process.env.OAS_DASH_PORT;
  let port = DASH_DEFAULT_PORT;
  if (rawPort !== undefined && rawPort !== "") {
    const n = Number(rawPort);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      throw new Error(`OAS_DASH_PORT must be a port number from 1 to 65535, got "${rawPort}"`);
    }
    port = n;
  }
  const rawHost = process.env.OAS_DASH_HOST?.trim();
  return { port, host: rawHost ? rawHost : DASH_DEFAULT_HOST };
}
