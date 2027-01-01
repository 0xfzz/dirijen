---
"@dirijen/web": patch
"@dirijen/web-sdk": patch
---

Consistency pass across the web UI: every control meets the 24px desktop and 44px touch target, tabs no
longer point at unmounted panels, and empty, loading, error, spinner, header and dialog patterns are shared.
Soft badge and alert outlines now sit close to their fill. Adds the `inspector.panelError` surface and an
`info` tone on `Spinner`.
