# Maintainer skill evaluations

Manual prompt suites for the three repository skills in `.agents/skills/`. This directory sits outside `.agents/skills/` so agents do not load test rubrics during normal work.

## Suites

| File | Skill | Tasks |
|---|---|---|
| [`dirijen-plan.md`](./dirijen-plan.md) | `dirijen-plan` | Small fast-path, root-cause-before-fix, honest completion state |
| [`dirijen-execute.md`](./dirijen-execute.md) | `dirijen-execute` | Pre-existing failures, strong property tests, targeted formal checks |
| [`dirijen-frontend.md`](./dirijen-frontend.md) | `dirijen-frontend` | `defineSurface` + gallery, visible connector lines + `ux-shots`, negative trigger |

## How to run a comparison

1. Create two throwaway worktrees — one on the old skill revision (`before`) and one on the edited skill (`after`):

   ```bash
   git worktree add /tmp/skill-eval-before HEAD
   git worktree add /tmp/skill-eval-after HEAD
   ```

   Apply the proposed skill edit only in `/tmp/skill-eval-after`.

2. Run each task prompt in a fresh agent session with no prior chat history — **3 runs on `before`** and **3 runs on `after`**.
3. Grade strictly against the binary **Pass when** / **Fail if** rubric in each file.
4. Record counts in the suite's **Results** table and remove the worktrees when done:

   ```bash
   git worktree remove --force /tmp/skill-eval-before /tmp/skill-eval-after
   ```

## Decision rule

- Keep an edit only if it passes more often, or passes equally often with less text.
- Three runs detect large effects only; treat a 2-to-3 difference as noise and re-run before keeping extra prose.
- Start with [`dirijen-execute.md`](./dirijen-execute.md) when budget is tight.
