---
"@dirijen/runtime": patch
"@dirijen/web": patch
"@dirijen/web-sdk": patch
---

Shrink prompts injected before recalled sessions and mentioned agents:

- `@session:` mentions no longer auto-preload the full `dirijen-recall` skill; explicit requests and `skill_load` still load it.
- Default recall turns use one short note (174 characters on turn 1, 50 on turn 2+) instead of a separate instruction block, and recalled session headers drop the repeated `[session ...]` line and `title: (untitled)`.
- Inline `@session:` tokens are stripped from the prompt and recall query, so they no longer pollute `query:` text.
- The `<dirijen_skills>` index lists one-line skill descriptions, and coordination, plugin, plugin-index, and recipe mention-block notes are about two-thirds shorter.
