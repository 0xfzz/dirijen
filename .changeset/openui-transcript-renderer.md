---
"@dirijen/runtime": minor
"@dirijen/coordination": minor
"@dirijen/web-sdk": minor
---

Add opt-in OpenUI transcript rendering with the toggleable built-in `dirijen-openui` skill, `disabledSkills` filtering across Turn 1 skill preload and MCP skill loading, and the `transcript.openuiBlock` surface contract. OpenUI output renders inline without a frame using OpenUI's own component library (`@openuidev/react-ui`: charts, tables, forms, tabs, steps, follow-ups), and the skill is generated from that library. The web build limit rises from 5 MB to 6 MB.
