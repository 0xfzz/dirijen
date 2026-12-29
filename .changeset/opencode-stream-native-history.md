---
"@dirijen/adapter-opencode": patch
---

Stream OpenCode native exports directly into a bounded latest-history window instead of loading and parsing the complete JSON document. Preserve v1/v2 tool payloads and paging while rejecting malformed or duplicate root exports, nonzero child results, nesting beyond 256 levels, and packed scalars beyond 8 Mi UTF-16 code units without returning partial pages.
