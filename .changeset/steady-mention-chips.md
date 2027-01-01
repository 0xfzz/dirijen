---
'@dirijen/web': patch
'@dirijen/web-sdk': patch
---

Fix mention chips in the composer and transcript.

- Long names and labels stay inside the chip, with the remove control reachable.
- Typing, pasting or deleting against a chip no longer turns it into raw `@token` text.
- Deleting the space after a chip no longer adds a blank line or opens file search.
- Removing a chip keeps the rest of the draft's spacing and the caret where they were.
- Copying or cutting text that holds a chip keeps the mention.
