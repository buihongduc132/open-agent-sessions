# A session store or a session's working dir can be on a network disk
- Trigger: first `oas skills` scan on main2 hung for more than 25 minutes (BN-141); main4 and pad1 were fine.
- Cause: `~/.pi/agent/sessions` of main2 links to the NFS disk of main4, and the project label ran `realpath` + `git rev-parse` in working dirs on that disk. NFS answered in 17-25 s per file.
- Fix: amendment A4: `src/uses/mounts.ts` checks `/proc/self/mounts` (nfs, autofs, …) before any file call; such a store is a failed source with a reason, the label comes from the path only.
- Rule: before a scan goes to a new machine, run `readlink -f` + `findmnt -T` on every store there. A test on one machine proves nothing about the disks of the next one.
