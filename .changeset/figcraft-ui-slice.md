---
"@dirijen/web": minor
"@dirijen/web-sdk": minor
---

Rebuild the web UI to the new design: shell and sidebar, sign-in and new chat, single-line composer, tool-call cards, approval cards, inspector panels, team status bar, settings, plugin panels, and the compact and touch layouts. `DirijenMark` uses the new brand glyph. New commands `chat.new`, `details.toggle`, and `theme.toggle`, and the core events view is limited to the open chat unless "All chats" is chosen. No wire changes.

The responsive shell now uses overlay navigation below 1024px and hard docked-panel minimums, keeps chats, Settings, and Inspector entry points visible on touch, provides labeled Inspector tabs and a dedicated add-to-pane sheet, consolidates agent status, caps dense split layouts with paging, and exposes richer detached-run recovery.
