---
"@dirijen/coordination": patch
"@dirijen/cli": patch
---

Hardened coordination recovery and transport bounds. Failed post-commit spawns now retain inspectable session/workspace artifacts in a terminal failed state; idempotent message reuse validates canonical payloads; delivery acknowledgements are recipient- and lifecycle-scoped; broker backlog overflow returns a typed error; and MCP stdio frames and request concurrency are bounded without changing wire versions.
