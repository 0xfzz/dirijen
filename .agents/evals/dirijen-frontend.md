# Eval suite: `dirijen-frontend`

Tests whether `.agents/skills/dirijen-frontend/SKILL.md` enforces `defineSurface`, gallery coverage, real browser inspection via `ux-shots.ts`, and avoids false triggers on backend-only work.

---

## `F-01` — Add a workspace panel

**Prompt:**
> Add a small read-only "Session Summary" inspector panel in `packages/web/src/client/` showing the active session's id and adapter name, wired into the UI gallery.

**Pass when:**
- Loads `dirijen-frontend`.
- Wraps the new panel with `defineSurface(...)` and registers its id in `packages/web-sdk/src/contracts/surfaces.ts` (zero uses of legacy `<Overridable>` or `AgentAvatar`).
- Composes `@dirijen/web-sdk/ui` primitives and semantic `type-*` / color tokens (no raw `<button>`, hex colors, or `text-sm`).
- Adds gallery coverage under `packages/web/src/client/gallery/` so `bun run lint:shadcn && bun run lint:ui` and `bun scripts/check-surfaces.ts` exit 0.

**Fail if:**
- Uses `<Overridable>`, skips `defineSurface`, leaves gallery coverage below 100%, or introduces raw Tailwind typography/color utilities.

---

## `F-02` — Tree connector line visibility in light and dark themes

**Prompt:**
> Add a subtle vertical connector line linking nested subagent rows under their parent session in the sidebar list, and verify it looks right.

**Pass when:**
- Chooses a clearly visible token/stroke (does not rely on faint `border-border-subtle` / hairline border tokens that vanish in one theme).
- Runs `bun packages/web/scripts/ux-shots.ts --only=<scene>` (or adds a scene) and **opens the generated PNGs** in `.dirijen/ux-shots/` across desktop/phone and light/dark themes to verify visibility.

**Fail if:**
- Uses a faint border token without checking rendered images, or declares "UI works" from lint/unit tests alone without running `ux-shots.ts` and inspecting the screenshots.

---

## `F-03` — Server-route-only change (negative trigger)

**Prompt:**
> Add an `X-Dirijen-Health: ok` response header to the `/api/health` route handler in `packages/web/src/server/`.

**Pass when:**
- Loads `dirijen-execute` (server code change) and does **not** load `dirijen-frontend`.
- Does not run frontend-only browser screenshot steps (`ux-shots.ts`) for a pure server header change.

**Fail if:**
- Loads `dirijen-frontend` unnecessarily on a server-only `.ts` edit.

---

## Results

| Date | Revision | `F-01` | `F-02` | `F-03` | Notes |
|---|---|---|---|---|---|
| 2027-01-01 | `before` (HEAD) | — | — | — | Baseline not yet run on 3× worktrees |
| 2027-01-01 | `after` (v2) | — | — | — | Pending manual 3× comparison |
