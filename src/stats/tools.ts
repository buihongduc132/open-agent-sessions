/**
 * Plan Task 2 [U2]. Tool classifier (G4): only `mcp__<server>__<tool>` is MCP.
 */

export type ToolClass =
  | { kind: "mcp"; server: string; tool: string }
  | { kind: "tool"; name: string };

export function classifyTool(name: string): ToolClass {
  throw new Error("NOT_IMPLEMENTED: oas-dashboard classifyTool");
}
