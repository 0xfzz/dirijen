---
name: dirijen-recall
description: Search earlier Dirijen sessions by keyword and read only the relevant turns. Use when the user references a past conversation, an earlier decision or fix, a session id (like ses_...), or asks to check earlier sessions about a topic.
---

# Dirijen Recall

Find what an earlier session (under any harness) decided or did, without
dumping whole transcripts into context.

## When to use

- The user mentions a past conversation, decision, bug fix, or session id.
- The user asks something like "check earlier sessions about X".
- You need context that a previous session likely already established.

## Steps

1. Search by keyword (add `--cwd "<repo>"` to scope to one repo, or omit it
   for a cross-repo search):

   ```bash
   dirijen recall "<keywords>" --cwd "<repo>" --json
   ```

2. Pick the candidate `sessionId`s from the titles and snippets. Prefer
   recent, on-topic hits; ignore matches that are only passing mentions.

3. Read a bounded slice of each candidate — never the whole transcript:

   ```bash
   dirijen read <sessionId> --compact --query "<keywords>" --max-chars 6000
   ```

   `--query` centers the digest on the matching turns; `--compact` keeps tool
   calls to one line; `--max-chars` caps the total output.

4. Answer with citations: the exact session ids, their dates, the harness
   (adapter) each ran under, and any file paths you verified. If nothing
   matched, say so plainly instead of guessing.

## Notes

- `dirijen sessions search "<keywords>"` is an alias for `dirijen recall`.
- No wrapper/adapter needs to be configured for recall: it reads local
  Dirijen state directly, read-only, even while a server holds the state lock.
- Quote multi-word queries so they reach the CLI as one argument.
