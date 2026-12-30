---
"@dirijen/coordination": minor
"@dirijen/platform": minor
"@dirijen/web": minor
"@dirijen/cli": minor
"@dirijen/runtime": patch
---

Integrate under your own git identity, lock worktree changes across processes, and provision new worktrees.

- **Behaviour change:** integration commits use the repository's git identity and `commit.gpgSign`, add a `Co-Authored-By` trailer for the participant, and run your git hooks. A refused commit leaves the checkout as it was and reports `COMMIT_REJECTED`. Changes that rewrite the hooks are not integrated automatically. `--skip-integration-hooks` turns hooks off.
- Other coordination git commands, including worktree creation, no longer run repository hooks.
- Worktree changes hold `.git/dirijen.lock`, so the web host and `dirijen agent daemon` no longer interleave on one repository.
- New `.dirijen/worktree.json`: `setup` commands, a `copy` allowlist and a per-lease `PORT`. **It applies only after you approve it** by starting the host from that repository with `--trust-local-code`.
- `includeDirty` now carries untracked files too.
