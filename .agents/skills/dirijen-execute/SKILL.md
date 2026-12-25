---
name: dirijen-execute
description: Execute Dirijen code changes and features with the 5-layer quality gate (static/smell, typecheck, unit, fast-check, tla-ts), frontend hand-off, and Conventional Commit + Changeset rules.
---

# Dirijen Execution & Quality Gate

Use this skill whenever implementing a change, bug fix, or new feature in the Dirijen repository (including when executing an `.artifact/*.md` plan).

## Mandatory 5-layer verification gate

| Layer | Command / Tool | When required | What it proves |
|---|---|---|---|
| **1. Static & code-smell** | `bun run check` | **Always** | Formatting, Biome lint + complexity ratchet, `@shadcn/lint` + UI gallery coverage, `knip` dead code, `oxlint --type-aware`, strict TS scan, boundaries, layering, duplicates, line counts, docs, skills sync, version checks, hygiene. |
| **2. Typecheck** | `bun run typecheck` | **Always** | Zero TypeScript 7 strict errors across workspace packages and plugins. |
| **3. Unit & regression tests** | `bun test <targeted>` then `bun run test` | **Always** | Happy paths, edge cases, error paths, and regression fixtures without mocking away the invariant. |
| **4. Property-based tests (`fast-check`)** | `*.property.test.ts` via `bun test` | **Pure / data / boundary logic** | Required when changing parsers, decoders, validators, serializers, normalizers, reducers, filters/rankers, path containment, or wire codecs. Check round-trips, idempotence, monotonicity, bounds, and crash freedom. |
| **5. Formal verification (`tla-ts`)** | `bun run formal` (Node 26 required) | **Stateful / concurrent / security logic** | Required when changing FSMs, queues, locks/leases, async turn lifecycles, auth/CSRF/redaction/containment, or protocol/hook contracts. Follow `FORMAL.md`: prefer `DIRECT` models importing production code, finite literal-union bounds, independent oracle invariants, and update package `formal/README.md`. |

## Frontend hand-off

If your change touches **any** frontend or UI file (`packages/web/src/client/**`, `packages/web-sdk/src/ui/**`, `packages/web-sdk/src/client/**`, `packages/plugin-annotation/**`, or `plugins/*/src/**` `*.tsx`/`*.css`), you **must** also load and follow **`dirijen-frontend`**.

## Anti-slop rules

- **No silent suppressions:** Do not add `biome-ignore`, `@ts-ignore`, `@ts-nocheck`, or `as unknown as` to turn a failing check green. Fix the root cause.
- **No widened bounds or skipped invariants:** Do not weaken TypeScript flags, ratchet baselines, property generators, or TLA-ts invariants to hide failures.
- **Tighten ratchets when you improve code:** When a change removes legacy complexity or duplicates, tighten the baseline with its `--write-baseline` flag.
- **Keep docs truthful:** Update `README.md` / `docs/` in the same change as behavior (`check-docs.ts` enforces links, scripts, API exports, and counts).

## Commits & per-package SemVer

- **Conventional Commits (enforced by `.githooks/commit-msg` and CI):** Format commits as `<type>(<scope>): <subject>` (lowercase start, no trailing period, <= 100 chars) using valid workspace scopes (`packages/*` / `plugins/*` dir names or curated cross-cutting scopes). Run `bun scripts/check-commit-msg.ts --self-test` if updating scope rules.
- **Changesets (per-package independent SemVer):** For any user-facing feature, fix, or breaking change to a publishable `@dirijen/*` package, add a concise `.changeset/<slug>.md` naming the exact package(s) and bump (`patch`, `minor`, or `major`). Never hand-edit `package.json#version`; releases apply via `bun run version:packages`.
- **Separate wire versions:** Do not couple `CONTRACT_VERSION` or `HOST_API_VERSION` to package SemVer.

## Plan sync & honest reporting

- When executing from an `.artifact/*.md` plan, update each Task ID's status (`[~]` → `[x]`/`[-]`) and record exact verification output and deviations in its Execution & Sync Log.
- Report exact commands run and real pass/fail outcomes. If Node 26 is unavailable for `bun run formal`, report that explicitly as an unverified blocker rather than skipping silently.
