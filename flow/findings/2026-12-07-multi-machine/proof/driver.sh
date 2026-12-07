#!/usr/bin/env bash
# Proof driver. Local config: agents=[opencode], hosts=[main2 -> ssh bhd-main4 -> wrapper running worktree oas with agents=[hermes]].
# Stand-in host: main2 has no new code yet, so a second ssh host (bhd-main4 over tailnet, own config dir) plays remote.
set -u
W=/data/c4t/dev/worktrees/oas-multi-machine
P=$W/flow/findings/2026-12-07-multi-machine/proof
export XDG_CACHE_HOME=/tmp/oas-proof/cache
rm -rf "$XDG_CACHE_HOME"
cd /tmp/oas-proof/local
O() { bun $W/bin/oas "$@"; }
step() { # name, then cmd...
  local n=$1; shift
  { echo "\$ $*"; echo "--- stdout"; "$@" 2>/tmp/oas-proof/err >/tmp/oas-proof/out; rc=$?; cat /tmp/oas-proof/out; echo "--- stderr"; cat /tmp/oas-proof/err; echo "--- exit $rc"; } > "$P/$n.snapshot.txt"
}
step 01-list-both-hosts-default-limit bash -c 'O() { bun '$W'/bin/oas "$@"; }; O session list --limit 0 | awk "{print \$1}" | sort | uniq -c; echo "-- newest 3 and oldest 2 rows:"; O session list --limit 0 | sed -n "1,3p;\$p" | cut -c1-110'
step 02-list-json-host-field bash -c 'bun '$W'/bin/oas session list --limit 0 --format json | bun -e "const r=JSON.parse(await Bun.stdin.text());const c={};for(const x of r)c[x.host]=(c[x.host]||0)+1;console.log(\"rows\",r.length,JSON.stringify(c));console.log(JSON.stringify(r.find(x=>x.host==\"main2\")))"'
step 03-host-filter-main2 O session list --limit 3 --host main2
step 03b-host-filter-local O session list --limit 3 --host local
step 03c-host-filter-unknown O session list --host nosuch
HID=$(bun $W/bin/oas session list --host main2 --limit 1 --format json 2>/dev/null | bun -e 'const r=JSON.parse(await Bun.stdin.text());console.log(r[0].id)')
step 04-read-remote-session bash -c "cd /tmp/oas-proof/local && bun $W/bin/oas session read --session hermes:hermes:$HID --host main2 --last 2 --format json | bun -e 'const d=JSON.parse(await Bun.stdin.text());const m=d.messages||[];console.log(JSON.stringify({id:d.id||d.session?.id,agent:d.agent||d.session?.agent,title:d.title||d.session?.title,messages:m.length,roles:m.map(x=>x.role),parts_chars:m.map(x=>JSON.stringify(x.parts).length)}))'"
step 04b-read-remote-session-local-miss O session read --session "hermes:hermes:$HID" --last 2
step 05-unreachable-host bash -c "cd /tmp/oas-proof/local-bad && bun $W/bin/oas session list --limit 0 | awk '{print \$1}' | sort | uniq -c"
step 05b-unreachable-host-stderr bash -c "cd /tmp/oas-proof/local-bad && bun $W/bin/oas session list --limit 3 >/dev/null; echo exit=\$?"
# --local-only never fans out: ssh shim logs every call
mkdir -p /tmp/oas-proof/shim; printf '#!/bin/sh\necho "ssh called: $*" >> /tmp/oas-proof/ssh-calls.log\nexec /usr/bin/ssh "$@"\n' > /tmp/oas-proof/shim/ssh; chmod +x /tmp/oas-proof/shim/ssh
rm -f /tmp/oas-proof/ssh-calls.log
step 06-local-only-no-ssh bash -c "cd /tmp/oas-proof/local-bad && PATH=/tmp/oas-proof/shim:\$PATH bun $W/bin/oas session list --limit 0 --local-only | awk '{print \$1}' | sort | uniq -c; echo \"ssh calls: \$(cat /tmp/oas-proof/ssh-calls.log 2>/dev/null | wc -l)\""
step 06b-local-only-env-no-ssh bash -c "cd /tmp/oas-proof/local-bad && PATH=/tmp/oas-proof/shim:\$PATH OAS_NO_HOSTS=1 bun $W/bin/oas session list --limit 0 | awk '{print \$1}' | sort | uniq -c; echo \"ssh calls: \$(cat /tmp/oas-proof/ssh-calls.log 2>/dev/null | wc -l)\""
step 06c-fanout-control-ssh-called bash -c "cd /tmp/oas-proof/local-bad && PATH=/tmp/oas-proof/shim:\$PATH bun $W/bin/oas session list --limit 1 >/dev/null 2>&1; echo \"ssh calls: \$(cat /tmp/oas-proof/ssh-calls.log | wc -l)\"; cut -c1-120 /tmp/oas-proof/ssh-calls.log"
