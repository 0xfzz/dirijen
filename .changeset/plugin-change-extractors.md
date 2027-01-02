---
"@dirijen/web": patch
---

Fix change extractors registered by plugins being ignored. They now run before the built-in ones, and cards already on screen update when a plugin loads.
