---
"@dirijen/web": patch
"@dirijen/platform": patch
---

A second `Ctrl+C` or `SIGTERM` while the web server is shutting down now kills the harness process
trees and exits with status 130, instead of being ignored.
