---
"@dirijen/runtime": minor
"@dirijen/web-sdk": minor
"@dirijen/web": minor
"@dirijen/platform": patch
"@dirijen/plugin-annotation": patch
---

Plugins can shape agent sessions and be used without a mention, without editing core. `agent.beforeLaunch` and `agent.beforePrompt` hooks run in the runtime for every harness launch and prompt (web, coordinator spawns, wakes, steers) and can deny or rewrite the user message; a policy hook that throws denies unless it registers with `onError: 'skip'`. A privileged `agent:session` capability (`ctx.agentSession.register`) adds MCP servers and environment to new sessions; core entries always win and reserved `DIRIJEN_*` and loader variables are refused. A manifest `agent` block plus a tool `destructive` flag enable per-plugin **Auto** mode (Settings → Plugins → Agent access, `PUT /api/plugins/:id/agent-mode`): the host builds the same turn grant a mention builds for read-only and non-destructive tools, shows the agent a short `<dirijen_plugin_index>` card block, allows one Auto plugin per claim, and lets a mention win. Nothing reaches a system prompt, and `plugin-system-prompt.test.ts` guards that.

New plugin seams: a `markdown.codeFence` extension point (draw a fenced block, for example a diagram), `transcript.message.actions` and `files.row.menu` action locations, and `"dirijenStyleSource"` so a plugin's CSS build scans the UI libraries it depends on (the host no longer lists `plugin-annotation`). A manifest whose `apiVersion` is not a valid semver range now fails to load instead of loading permissively, and unknown manifest keys are logged. `POST /api/plugins/install` also accepts `{ package }` for a package already installed on the host, and a plugin scaffolded outside this repository links the host SDK so it installs, builds and typechecks. The `launchOverrides` runtime option now also receives the session; `@dirijen/platform` `statSync` always throws on a missing entry.
