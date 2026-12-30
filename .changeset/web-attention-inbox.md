---
"@dirijen/web": minor
---

Add a "Needs you" inbox to the web UI.

- The sidebar lists every unanswered ask across sessions and coordination runs, longest wait first.
- `Cmd/Ctrl+J` jumps to the next blocked agent and focuses its card.
- Opt-in browser notifications announce asks that arrive while the tab is not focused. Their text carries no session content. Web Push is not included, so the page must be open.
- Plugins can override `attention.inbox`, `attention.inbox.item` and `attention.inbox.empty`, or add to the `attention.inbox.header` slot.
