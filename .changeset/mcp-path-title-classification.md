---
"@dirijen/adapter-agy": patch
"@dirijen/adapter-claude": patch
"@dirijen/adapter-codex": patch
"@dirijen/adapter-commandcode": patch
"@dirijen/adapter-opencode": patch
---

Classify MCP tools per wrapper instead of treating any tool name containing `/` as an MCP `server/tool` identifier. Path-bearing ACP titles and relative file paths (for example `Edit /workspace/src/app.ts`, `tmp/work/.env`, and shell command titles) now classify through the harness's native `kind` or title mapping, so edits, reads, and shell calls are no longer counted as `mcp` in tool summaries.
