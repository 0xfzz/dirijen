---
"@dirijen/adapter-pi": minor
---

Enable session-scoped MCP delivery for Pi: launch with a shipped in-memory extension that registers session `mcpServers` via `pi.registerMcpServer()` from `DIRIJEN_PI_MCP_SERVERS`, so host-injected `dirijen` MCP tools load without writing user or project `mcp.json`.
