---
"@dirijen/web-sdk": patch
"@dirijen/web": patch
---

Refresh plugin capability grants from the current manifest and discovery trust tier on boot instead of treating the previously persisted grant snapshot as authoritative, so manifest capability updates such as `host:process`/`host:fs`/`host:net` for the bundled browser and Android plugins take effect after restart and removed capabilities are revoked.
