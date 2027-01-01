---
"@dirijen/web-sdk": minor
"@dirijen/web": minor
---

Plugins can now edit the web UI region by region. Props passed to `<Original>` are applied (they were ignored before), every screen region is a surface declared with `defineSurface`, and `listSurfaces()` returns the catalog.

Behaviour changes: the login screen, the permission, trust and auth cards, and the plugin manager are now add-only. Wrapping, replacing or disabling them, registering a page or settings section with id `plugins`, and translating those cards through display translators are rejected or ignored.
