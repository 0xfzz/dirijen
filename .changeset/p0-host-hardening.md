---
"@dirijen/web": minor
"@dirijen/runtime": minor
"@dirijen/platform": minor
"@dirijen/protocol": minor
"@dirijen/coordination": patch
"@dirijen/cli": patch
---

Harden the local host.

- Git panel and worktree routes pass revisions after `--end-of-options`, and a `commit` query that is not a commit SHA is rejected.
- With authentication disabled, the web server now checks the `Host` header and requires same-origin writes. List extra hostnames in `DIRIJEN_WEB_ALLOWED_HOSTS`.
- **Behaviour change:** workspace, `--plugin` and `--adapter-dir` packages no longer run until approved. Start once with `--trust-local-code`, and again after they change.
- Event retention is per session, and streamed deltas are merged before old events are dropped.
- Harness process trees left by a killed host are reaped on the next start, and `SIGHUP` from a terminal shuts down gracefully.
- Locks, host descriptors and `daemon --stop` compare process start times, so a reused pid is never trusted or signalled.
