---
"@dirijen/harness-kit": minor
"@dirijen/adapter-claude": patch
"@dirijen/adapter-codex": patch
"@dirijen/adapter-opencode": patch
"@dirijen/adapter-commandcode": patch
"@dirijen/adapter-agy": patch
"@dirijen/adapter-pi": patch
"@dirijen/runtime": patch
"@dirijen/web": patch
---

The context meter shows a percentage wherever a window size can be known. Adapters
now list each model's window, a session with no listed size reuses what the same
model reported before, and an empty conversation reads 0%. History with no
reported token count is estimated and marked `~`. A failed pi request no longer
resets the meter, and opening an old session no longer moves it up the sidebar
when its window is filled in.
