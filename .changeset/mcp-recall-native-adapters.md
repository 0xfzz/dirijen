---
"@dirijen/cli": patch
---

Load read-only adapters lazily in the `dirijen mcp` recall toolset so `recall_view`, `recall_search`, and pointer reads work for newly imported or adopted harness sessions whose transcripts live in native history.
