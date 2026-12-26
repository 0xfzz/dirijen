---
'@dirijen/platform': minor
'@dirijen/protocol': minor
'@dirijen/harness-kit': minor
'@dirijen/runtime': minor
'@dirijen/coordination': minor
'@dirijen/cli': minor
'@dirijen/web-sdk': minor
'@dirijen/web': minor
'@dirijen/adapter-claude': minor
'@dirijen/adapter-codex': minor
'@dirijen/adapter-opencode': minor
'@dirijen/adapter-agy': minor
'@dirijen/adapter-pi': minor
'@dirijen/adapter-commandcode': minor
---

Unified the session-scoped MCP surface, on-demand skills, VCC recall views, plugin agent tools, and coordination stabilization:

- Added the `dirijen mcp` stdio server (coordination `agent_*`, recall, skills/resources, plugin meta-tools), a loopback host bridge with per-session bearer tokens/revocation, and memory-only runtime session MCP + skill-preload providers.
- Moved built-in and dynamic `dirijen-recipe-*` skills into the runtime bundle with one-time index injection, trigger-based prompt/queued/steer rendering, compaction reset, and progressive references; removed CLI `skills install`, worktree skill seeding, Settings → Tools, and built-in harness install contributions, with safe SHA-256 legacy global cleanup.
- Added non-privileged plugin `agent:tools` capability, deterministic registry/schema validation/hooks/queue/timeout dispatch, `plugin_guide`/`plugin_execute`, session-KV pruning, and the synthetic home-camera fixture.
- Added VCC recall parity: authoritative lossless full view guidance, aligned brief/adaptive/transposed/search pointer formatting, `contextLines` jumps, deterministic chunk/cursor paging, cross-harness IR/adapter normalization, and MCP recall wiring.
- Stabilized coordination: MCP-first prompts with CLI fallback, ask-aware recipe waits, run deadline propagation/closure, atomic host lockfile election with DC-8 precedence, watch resubscription, bounded waits, and recipe guardrails persisting recipe metadata and returning corrective MCP errors.
- Verified adapter MCP delivery across Claude/OpenCode/Agy/CommandCode and Codex app-server (session-scoped thread config); Pi remains fail-closed with documented CLI fallback and untouched config.
