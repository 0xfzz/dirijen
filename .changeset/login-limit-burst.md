---
"@dirijen/web": patch
---

Fix the login limit: requests sent all at once could each get a password guess. An attempt now counts against the limit while its password is being checked.
