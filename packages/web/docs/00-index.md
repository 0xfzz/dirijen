# `@dirijen/web` — documentation

Detailed architecture, HTTP/SSE wire contract, security/persistence operations, and UI design-system reference for `@dirijen/web`. For quickstart commands, see [README.md](../README.md); for shared plugin contracts and authoring APIs, see [`@dirijen/web-sdk`](../../web-sdk/docs/00-index.md).

| Doc | What is in it |
|---|---|
| [01 — Architecture](./01-architecture.md) | Microkernel composition (`server.ts`), core boundaries (`R1`–`R4`), server modules, client feature modules, and plugin host integration. |
| [02 — Features & API](./02-features-and-api.md) | Explicit `@plugin:`/`@recipe:` composer mentions, fail-closed grants, Settings → Recipes, `/api/plugins/agent-tools` and `/api/coordination/recipes`, pinned run metadata, and `ctx.recipes` / `coordination.recipeEditor` / `coordination.recipeRunView` seams. |
| [02 — Interface C (HTTP + SSE)](./02-interface-c.md) | All 142 route registrations across `src/server/routes/*.ts` (19 route modules), SSE backfill/reconnect semantics, wire-parity checks, media route, plugin KV/reload endpoints, and plugin route mounting/overrides. |
| [03 — Security & operations](./03-security-and-ops.md) | Fail-closed auth (`scrypt`, HS256 JWT, rotating refresh families, CSRF), CSP/security headers, SQLite schema (`dirijen.db`), CLI/env config, and testing (`lint:ui`, `test`, `test:e2e`). |
| [04 — UI & design system](./04-ui-and-design-system.md) | Tokens (`globals.css`), Tailwind v4 + `@layer dirijen-plugins`, `components.json`, `lint-shadcn.ts` enforcement, motion primitives and the `dirijen-web:animations` preference, `/__ui-gallery`, Unified Display IR adapters, and Plugin Manager UI (`/plugins`). |
| [05 — Remote deployment](./05-remote-deployment.md) | Latency-first proxy/CDN contract for remote access: HTTP/2-3 + TLS 1.3, precompressed immutable assets, unbuffered SSE, no API caching, single-request bootstrap. |
