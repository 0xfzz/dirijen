---
"@dirijen/web": patch
"@dirijen/web-sdk": patch
---

Fluid transcript entrance and running animations (280ms/8px glide via `--ease-decel`, 220ms/4px per-block streaming Markdown fade-in, `240ms`/`180ms` disclosure unfold/fold, calm semantic text shimmer on active thinking/running tool labels/busy indicator, breathing sparkle + 3-line soft-masked live thinking preview that auto-folds to `Thought` when settled, present-tense running tool labels, and reliable `useLiveMessageIds` arrival gating for sent user messages and assistant turns), extend `LiveAppear` with `variant="block" | "stream"` and `false -> true` activation across transcript blocks (`live`/`activeStreaming`/`autoOpenFailed`/`appearKey` forwarded through the block display translator), add a replayable transcript motion demo in the UI gallery, add a quick `Animations` toggle in the conversation menu, and fix real-time streaming shell/task output with a rolling tail window, `Live` cue, and `Jump to tail`.
