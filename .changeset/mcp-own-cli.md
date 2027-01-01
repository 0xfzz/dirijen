---
"@dirijen/coordination": patch
---

A host now starts agents' `dirijen` tools with the CLI that ships beside it, before any `dirijen` on `PATH`. An installed CLI of another version no longer hides newer tools such as `agent_delegate`. `DIRIJEN_BIN` still overrides both.
