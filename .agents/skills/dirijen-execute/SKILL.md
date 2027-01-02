---
name: dirijen-execute
description: Use when changing any code, test, script, or config in Dirijen, when executing an approved .artifact plan, and before committing or saying work is done. Covers required checks, property tests, formal models, commits, and changesets.
---

# Dirijen Execution & Quality Gate

Use this skill whenever implementing a change, bug fix, or new feature in the Dirijen repository (including when executing an `.artifact/*.md` plan).

## Mandatory 5-layer verification gate

| Layer | Command / Tool | When required | What it proves |
|---|---|---|---|
| **1. Static & code-smell** | `bun run check` | **Always** | Formatting, Biome lint + complexity ratchet, `@shadcn/lint` + UI gallery coverage, `oxlint --type-aware`, strict TS scan, boundaries, layering, duplicates, line counts, docs, skills sync, version checks, hygiene. Runs every step and lists all failures at the end. |
| **2. Typecheck** | `bun run typecheck` | **Always** | Zero TypeScript 7 strict errors across workspace packages and plugins. |
| **3. Unit & regression tests** | `bun test <targeted>` then `bun run test` | **Always** | Happy paths, edge cases, error paths, and regression fixtures without mocking away the invariant. |
| **4. Property-based tests (`fast-check`)** | `*.property.test.ts` via `bun test` | **Pure / data / boundary logic** | Required when changing parsers, decoders, validators, serializers, normalizers, reducers, filters/rankers, path containment, or wire codecs. Assert the strongest property that holds (see below). |
| **5. Formal verification (`tla-ts`)** | `bun run formal:affected` | **Every code change** (it picks the models, often none) | Required when changing FSMs, queues, locks/leases, async turn lifecycles, auth/CSRF/redaction/containment, or protocol/hook contracts. Follow `FORMAL.md`: prefer `DIRECT` models importing production code, finite literal-union bounds, independent oracle invariants, and update package `formal/README.md`. |

- **Layer 1:** `check` includes `check:dead-code`. Delete what it reports instead of adding suppressions.
- **Layer 4:** round-trip or comparison with a reference > idempotence > invariant > "does not crash". A test proves nothing if it repeats the implementation, or if `fc.pre` or `.filter` discards most inputs; build valid inputs in the generator instead.
- **Layer 5:** `formal:affected` runs the models that import or cite what you changed. CI runs the same on a pull request and on `main`, and every model nightly. Needs Node 26 first on `PATH`. If `node -v` is older, look for an installed Node 26 (for example with your version manager) before reporting this layer as blocked.

## Keep formal models current

A change is not finished while a related model describes the old code. Do this without being asked, before you say "done":

1. Run `bun run check`. It names every hand-written model whose cited source changed, and every model that names a missing file.
2. For each one, read the source diff next to the model. Update its actions, bounds, and rules to match the new behaviour, then record that one review: `bun scripts/check-formal-freshness.ts --accept <model>`. If behaviour did not change (a rename, a refactor), say so in your report and accept.
3. Run `bun run formal:affected`. For a broken rule, decide whether the code or the model is wrong. Change a rule only when the intended behaviour changed, and say which.
4. New states, retries, permissions, or failure paths need a new action or rule, not only a passing run.

| Never | Because |
|---|---|
| Accept a model you did not compare, or use `--accept-all` | the check then proves nothing |
| Weaken a rule, narrow a bound, or delete a model to get green | the defect stays, unseen |
| Report `inconclusive` as passed | the search did not finish; name the model and the reason |

## Before you start, and before you say "done"

Run the gate **before editing** and note what already fails.

| You want to say | You need | This is not enough |
|---|---|---|
| "Tests pass" | this session's output, 0 failures | an earlier run, or only the targeted tests |
| "No new failures" | the same failures before and after, listed by name | "they look unrelated" |
| "Bug fixed" | the original steps now work, and the new test fails without the fix | the new test passes |
| "UI works" | `ux-shots` passes and you looked at the images | lint and unit tests |

`verify` stops at the first failing stage, so run `typecheck` and `test` yourself if `check` fails. Never report `verify` as passing when it exits non-zero: name the failing step and whether it failed before your change.

For changes to auth, containment, approvals, stored data, wire formats, or concurrency, offer an independent review before "done". Give the reviewer the diff and the plan, not the chat. Check each finding against the code before acting on it.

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
