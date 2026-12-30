---
"@dirijen/web": minor
"@dirijen/web-sdk": minor
"@dirijen/protocol": patch
---

Close the review loop. Draft comments on diff lines in the Changes panel and send them to the agent as one `<dirijen_review>` block through the new `review` prompt-reference kind; drafts survive a reload, follow their lines when the diff changes, and are marked stale when they cannot. The Changes panel exposes a `git.panel.actions` slot (used by the new `pull-request` workspace plugin) and a `git.review.bar` override. Plugin process spawns accept `extraEnv`, and `@dirijen/protocol/prompt-block` exports `neutralizeDirijenTags`.
