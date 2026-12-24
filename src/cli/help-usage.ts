/** `oas --help`: the "Usage stats" block (stats, usage, skills, dash). */
export function printUsageHelp(): void {
  console.log("  Usage stats:");
  console.log("    stats                 Aggregate usage by axis (project|agent|model|host) and stat");
  console.log("      --group-by AXES       Up to 2 axes, comma separated (default: agent)");
  console.log("      --metric STATS        sessions,messages,tokens,duration,tools,mcp,skills");
  console.log("      --where FILTER        axis=v1,v2;axis2=v3");
  console.log("      --min LIMITS          stat=N;stat2=M (drop groups below N)");
  console.log("      --format FORMAT       json (default), text or rows");
  console.log("      --local-only          Skip remote hosts");
  console.log("    usage                 Fleet tokens, API cost and quota windows by host|provider|model|project|ticket|topic");
  console.log("      --since T / --until T ISO time or 30m|24h|7d before now (default: last 7d)");
  console.log("      --group-by AXES       Up to 3 axes (default: project)");
  console.log("      --format FORMAT       json (default), text or events (this machine's raw payload)");
  console.log("      --local-only          Skip remote hosts");
  console.log("      --board-snapshot F    Board snapshot for ticket/topic (default ~/.cache/oas/board-snapshot.json)");
  console.log("      --quota-snapshot F    Quota-dashboard snapshot.json for 5h/7d windows");
  console.log("    skills                Cmd and skill uses by session, harness and machine; least / never used");
  console.log("      --since T / --until T ISO time or 30m|24h|45d before now (default: last 45d)");
  console.log("      --kind cmd|skill      One kind only");
  console.log("      --status STATUS       never, rare, used, new or undated");
  console.log("      --format FORMAT       json (default), text or events (this machine's raw payload)");
  console.log("      --local-only          Skip remote hosts");
  console.log("    dash serve            Serve the usage dashboard (--port N, --host ADDR)");
  console.log("");
}
