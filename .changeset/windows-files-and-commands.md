---
"@dirijen/platform": patch
---

Windows fixes: closing a database now releases its files at once (they could stay
locked until garbage collection, so the folder could not be deleted), and command
lookup tries the `PATHEXT` extensions, so `node` finds `node.exe`.
