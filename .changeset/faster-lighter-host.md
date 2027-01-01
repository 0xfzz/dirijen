---
"@dirijen/runtime": minor
"@dirijen/platform": minor
"@dirijen/web": minor
"@dirijen/plugin-annotation": minor
---

Faster and much smaller. The search index stores words instead of a copy of every
message, so saving an event no longer stalls the server. Old copies are removed
in the background after the database is backed up, once each chat has been
compared with its harness transcript. This is a one-way change to the database:
restore the `.backup` file before going back to an older version.

Quick search now covers prompts, replies and titles; regex search still reads
whole transcripts. Plugin servers stop loading React, the client fetches chat
views when first needed, and `bun run --cwd packages/web build:server` compiles
the server into one program.

Fixes the transcript no longer following new replies after an edit that shrinks
and regrows the composer, such as replacing a selected draft.
