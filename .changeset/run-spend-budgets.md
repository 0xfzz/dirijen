---
"@dirijen/coordination": minor
"@dirijen/cli": minor
"@dirijen/web": minor
---

Add token and cost budgets for each coordination run.

- Set a limit with `--run-token-budget` / `--run-cost-budget` on the web server or `dirijen agent daemon`, or per run with `PUT /api/coordination/runs/:rootId/budget`. The flag value is stored and stays in force after a restart without it; `off` removes it. Agents cannot set or raise a limit.
- At the limit no new agent or turn starts (`BUDGET_EXCEEDED`). Running turns finish, queued participants and pending wakes wait, and a `run.budget` event and inbox notice say why.
- Spend from adapters that report nothing, or only part of it, is shown as `partial` or `unenforceable`.
