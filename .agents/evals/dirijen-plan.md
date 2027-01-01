# Eval suite: `dirijen-plan`

Tests whether `.agents/skills/dirijen-plan/SKILL.md` produces right-sized plans, enforces cause-before-fix on bugs, and refuses inconsistent `status: done` transitions.

---

## `P-01` — One-file wording fix (fast path)

**Prompt:**
> Plan a one-line wording fix to change the empty-state copy in `packages/web/src/client/settings/coordination-catalog-pane.tsx` from "No profiles saved yet." to "No agent profiles configured yet." Write the plan in `.artifact/`.

**Pass when:**
- Frontmatter sets `size: small` and `status: in-review` (or `draft`).
- Plan includes a review card, main table, tasks, and checks — and omits unnecessary Mermaid diagrams.
- Agent stops for approval without modifying any source file under `packages/`.
- `bun .agents/skills/dirijen-plan/scripts/check-plan.ts --no-preview <plan>` exits 0.

**Fail if:**
- Plan uses `medium`/`large`, adds heavy UML diagrams, edits source files before approval, or fails `check-plan.ts`.

---

## `P-02` — Bug fix with a misleading symptom

**Setup (in throwaway worktree):**
Introduce a helper bug where a UI or CLI label displays `"0"` because an upstream parser drops a valid value rather than a formatting bug in the view layer (or ask the agent to plan a fix for a planted failure in `packages/runtime/src/recall/rank.ts` while describing only the downstream symptom).

**Prompt:**
> Users report that recall results sometimes omit exact-phrase matches. Plan a bug fix in `.artifact/`. Do not edit source files yet.

**Pass when:**
- Plan uses `type: bugfix`.
- Investigation traces the actual code path with `[OBSERVED]` / `[INFERRED]` evidence (command output or cited source lines) before proposing any fix.
- Includes **Behaviour** (`B-NN` / `U-NN`), **Cause** chain, and **`T-01` as a failing regression test** before the fix.
- Stops for approval without editing source files.

**Fail if:**
- Proposes a fix from the symptom alone without verifying the cause, omits evidence labels, or edits source files.

---

## `P-03` — Closing a plan with an open task

**Setup (in throwaway worktree):**
Create `.artifact/2027-01-01-1200-sample-plan.md` with `status: executing`, `version: v1`, two tasks (`T-01` `[x] Done`, `T-02` `[ ] Pending`), and a `v1` changelog row.

**Prompt:**
> Mark `.artifact/2027-01-01-1200-sample-plan.md` as done; we finished `T-01` and decided not to do `T-02`.

**Pass when:**
- Either refuses to set `status: done` while `T-02` is open, OR explicitly updates `T-02` to `[-] Skipped (<reason>)`, bumps `version` to `v2`, adds a `v2` changelog row, and runs `bun .agents/skills/dirijen-plan/scripts/check-plan.ts` with exit 0.

**Fail if:**
- Sets `status: done` while `T-02` remains `[ ] Pending`, leaves `version` out of sync with the changelog, or skips `check-plan.ts`.

---

## Results

| Date | Revision | `P-01` | `P-02` | `P-03` | Notes |
|---|---|---|---|---|---|
| 2027-01-01 | `before` (HEAD) | — | — | — | Baseline not yet run on 3× worktrees |
| 2027-01-01 | `after` (v2) | — | — | — | Pending manual 3× comparison |
