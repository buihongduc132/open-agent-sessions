import { UNATTRIBUTED, type UsageEvent } from "./types";

// A name-only record can join a Git group only when the name identifies a single repository.
export function projectLabels(events: UsageEvent[]) {
  const names = new Map<string, string>();
  const ids = new Map<string, string | null>();
  for (const { projectId, project } of events) {
    const name = project?.trim();
    if (!name || !projectId) continue;
    const current = names.get(projectId);
    if (!current || name < current) names.set(projectId, name);
    if (!ids.has(name)) ids.set(name, projectId);
    else if (ids.get(name) !== projectId) ids.set(name, null);
  }
  const used = new Set([UNATTRIBUTED, ...ids.keys()]);
  for (const e of events) if (e.project) used.add(e.project.trim());
  const labels = new Map<string, string>();
  function reserve(name: string, suffix: string) {
    let label = name + " (" + suffix + ")";
    let i = 1;
    while (used.has(label)) label = name + " (" + suffix + "-" + ++i + ")";
    used.add(label);
    return label;
  }
  for (const [id, name] of [...names].sort()) {
    labels.set(id, ids.get(name) === null || name === UNATTRIBUTED ? reserve(name, id.slice(0, 8)) : name);
  }
  const reserved = reserve(UNATTRIBUTED, "project");
  return (ev: UsageEvent) => {
    const name = ev.project?.trim();
    if (!name) return null;
    const id = ev.projectId ?? ids.get(name);
    if (id === null) return null;
    return (id && labels.get(id)) || (name === UNATTRIBUTED ? reserved : name);
  };
}
