/**
 * Plan Task 2 [U2]. Tool classifier (G4): only `mcp__<server>__<tool>` is MCP.
 */

export type ToolClass =
  | { kind: "mcp"; server: string; tool: string }
  | { kind: "tool"; name: string };

const MCP_RE = /^mcp__(.+?)__(.+)$/;

export function classifyTool(name: string): ToolClass {
  const m = MCP_RE.exec(name);
  if (m && m[1] && m[2]) return { kind: "mcp", server: m[1], tool: m[2] };
  return { kind: "tool", name };
}
