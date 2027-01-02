---
"@dirijen/runtime": patch
"@dirijen/web": patch
---

Inject pointer-only recall context instead of a digest summary, and stop session mentions from rendering duplicate prompt-reference chips:

- Recalled session blocks now contain metadata plus an `Inspect:` hint (`recall_view` or the configured CLI view) instead of pre-injected `brief:`/`adaptive:` digest text.
- Session references no longer leak into `promptReferences`, so message bubbles show one session mention chip instead of two.
