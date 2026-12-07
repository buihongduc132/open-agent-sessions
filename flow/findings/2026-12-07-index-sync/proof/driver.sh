#!/usr/bin/env bash
# Index-sync proof driver. Local cfg: hosts=[main2 -> ssh bhd-main4 -> wrapper running worktree oas, agent hermes].
# main2 has no oas yet, so a second ssh host name (bhd-main4, same tailnet machine) is the stand-in remote.
# Setup (configs, wrapper) lives in /tmp/oas-idx (not committed). Outputs only metadata, no message bodies.
set -u
W=/data/c4t/dev/worktrees/oas-index-sync
P=$W/flow/findings/2026-12-07-index-sync/proof
R=/tmp/oas-idx
export XDG_CACHE_HOME=$R/cache
O() { bun $W/bin/oas "$@"; }
export -f O 2>/dev/null; export W
step() { local n=$1; shift; { echo "\$ $*"; echo "--- stdout"; "$@" 2>$R/err >$R/out; rc=$?; cat $R/out; echo "--- stderr"; cat $R/err; echo "--- exit $rc"; } > "$P/$n.snapshot.txt"; }
# ssh shim: logs every call, then runs real ssh. BAD shim: logs and fails.
mkdir -p $R/shim $R/shimbad
printf '#!/bin/sh\necho "ssh called: $*" >> %s/ssh-calls.log\nexec /usr/bin/ssh "$@"\n' $R > $R/shim/ssh
printf '#!/bin/sh\necho "ssh called: $*" >> %s/ssh-calls.log\necho "ssh: simulated network down" >&2\nexit 255\n' $R > $R/shimbad/ssh
chmod +x $R/shim/ssh $R/shimbad/ssh
cd $R/local
rm -rf $R/cache; mkdir -p $R/cache; rm -f $R/ssh-calls.log

step 01-sync-writes-replica bash -c 'O sync; echo "-- replica file:"; f=$XDG_CACHE_HOME/oas/index/main2.json; stat -c "mode=%a size=%s %n" $f; stat -c "dir mode=%a %n" $XDG_CACHE_HOME/oas/index; bun -e "const j=JSON.parse(require(\"fs\").readFileSync(\"$f\",\"utf8\"));console.log(\"rows=\"+j.rows.length,\"synced_at=\"+j.ts,\"rows_with_snippet=\"+j.rows.filter(r=>r.snippet).length)"'

: > $R/ssh-calls.log
step 02-list-no-ssh bash -c 'export PATH='$R'/shim:$PATH; time (O session list --limit 5 | cut -c1-130); echo "ssh calls: $(wc -l < '$R'/ssh-calls.log)"'
step 03-search-title-no-ssh bash -c ': > '$R'/ssh-calls.log; export PATH='$R'/shim:$PATH; time (O session search --text workspace | head -3 | cut -c1-130); echo "ssh calls: $(wc -l < '$R'/ssh-calls.log)"'
step 04-search-snippet-hit bash -c ': > '$R'/ssh-calls.log; export PATH='$R'/shim:$PATH; echo "query: deliverable (word absent from every title, present in snippets)"; O session search --text deliverable | head -5 | cut -c1-120; echo "hits: $(O session search --text deliverable | grep -c "^\[main2\]")"; echo "titles containing the word: $(O session list --limit 0 | grep -ci deliverable)"; echo "ssh calls: $(wc -l < '$R'/ssh-calls.log)"'
step 05-offline-list-from-replica bash -c 'cd '$R'/local-bad; : > '$R'/ssh-calls.log; export PATH='$R'/shimbad:$PATH; echo "(config ssh host renamed to bhd-deadhost-nosuch; ssh shim fails with 255)"; time (O session list --limit 3 | cut -c1-130); O session search --text workspace | head -2 | cut -c1-130; echo "ssh calls: $(wc -l < '$R'/ssh-calls.log)"'
step 05b-offline-fresh-control bash -c 'cd '$R'/local-bad; : > '$R'/ssh-calls.log; export PATH='$R'/shimbad:$PATH; O session list --limit 3 --fresh | cut -c1-130; echo "ssh calls: $(wc -l < '$R'/ssh-calls.log)"'
HID=$(O session list --limit 1 --format json 2>/dev/null | bun -e 'const r=JSON.parse(await Bun.stdin.text());console.log(r[0].agent+":"+r[0].alias+":"+r[0].id)')
step 06-read-unreachable-body-not-synced bash -c 'cd '$R'/local-bad; export PATH='$R'/shimbad:$PATH; O session read --session '"$HID"' --host main2 --last 2 | cut -c1-200; echo "exit=${PIPESTATUS[0]}"'
step 06b-read-reachable-control bash -c 'O session read --session '"$HID"' --host main2 --last 1 --format json | bun -e "const d=JSON.parse(await Bun.stdin.text());console.log(JSON.stringify({id:d.id||d.session?.id,messages:(d.messages||[]).length}))"'
step 07-fresh-live-fanout bash -c ': > '$R'/ssh-calls.log; export PATH='$R'/shim:$PATH; O session list --limit 3 --fresh | cut -c1-130; echo "ssh calls: $(wc -l < '$R'/ssh-calls.log)"; cut -c1-110 '$R'/ssh-calls.log | head -3'
step 07b-fresh-search-live bash -c ': > '$R'/ssh-calls.log; export PATH='$R'/shim:$PATH; O session search --text session --fresh | head -3 | cut -c1-130; echo "ssh calls: $(wc -l < '$R'/ssh-calls.log)"'

# schedule: crontab shim (file-backed) so the real user crontab stays untouched
mkdir -p $R/cron; rm -f $R/cron/tab
cat > $R/cron/crontab <<'CT'
#!/bin/sh
T=/tmp/oas-idx/cron/tab
if [ "$1" = "-l" ]; then [ -f $T ] && cat $T || { echo "no crontab for user" >&2; exit 1; }; else cat > $T; fi
CT
chmod +x $R/cron/crontab
step 08-schedule-twice-installed-once bash -c 'export PATH='$R'/cron:$PATH OAS_SYNC_OAS='$R'/remote-oas.sh; bash '$W'/ops/deploy/oas-sync-schedule.sh; echo "-- run 2"; bash '$W'/ops/deploy/oas-sync-schedule.sh; echo "-- crontab (shim file) lines with # oas-sync: $(crontab -l | grep -c "# oas-sync")"; crontab -l | cut -c1-200'

# 05c: aged replica copy (ts moved back 3h) shows the age in the marker while offline
rm -rf $R/cache-aged; mkdir -p $R/cache-aged/oas/index; chmod 700 $R/cache-aged/oas/index
bun -e 'const f="/tmp/oas-idx/cache/oas/index/main2.json";const j=JSON.parse(require("fs").readFileSync(f,"utf8"));j.ts=new Date(Date.now()-3*3600e3).toISOString();require("fs").writeFileSync("/tmp/oas-idx/cache-aged/oas/index/main2.json",JSON.stringify(j),{mode:0o600})'
step 05c-offline-aged-replica-marker bash -c 'cd '$R'/local-bad; : > '$R'/ssh-calls.log; export XDG_CACHE_HOME='$R'/cache-aged PATH='$R'/shimbad:$PATH; O session list --limit 2 | cut -c1-130; echo "ssh calls: $(wc -l < '$R'/ssh-calls.log)"'
