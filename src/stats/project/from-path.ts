/** Match the outermost repository marker before considering nested directories. */
export function nameFromMarker(path: string): string | null {
  const parts = path.split("/").filter(Boolean);
  for (const [i, part] of parts.entries()) {
    const repo = /^(.+?)[.-]wt-.+/.exec(part)?.[1];
    if (repo) return repo;
    if (i && (part === ".worktrees" || /^\.wt-.+/.test(part) ||
      (part === ".claude" && parts[i + 1] === "worktrees"))) return parts[i - 1];
    if (part === ".local" && parts[i + 1] === "state" && parts[i + 2]) return parts[i + 2];
  }
  return null;
}

// Undefined means ordinary path. A bare ticket has no repository evidence.
export function deletedCheckout(path: string): string | null | undefined {
  const parts = path.split("/").filter(Boolean);
  const at = parts.indexOf("worktrees");
  const checkout = at >= 0 ? parts[at + 1] : parts.at(-1);
  const ticket = /^(?:wt-)?[A-Z][A-Z0-9]*-\d+(?:-(.+))?$/.exec(checkout ?? "");
  if (!ticket) return undefined;
  // Only the explicit worktrees directory establishes the TICKET-repo convention.
  return at >= 0 ? ticket[1]?.trim() || null : null;
}

export function nameOfNetworkPath(path: string): string | null {
  const parts = path.split("/").filter(Boolean);
  const at = parts.indexOf("worktrees");
  const ticket = deletedCheckout(path);
  return ticket ?? nameFromMarker(path) ?? (ticket !== undefined ? ticket : (at >= 0 ? parts[at + 1] : undefined) ?? parts.at(-1) ?? null);
}
