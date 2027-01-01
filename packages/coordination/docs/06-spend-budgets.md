# Spend budgets

A token budget, a cost budget, or both, for each run root. They sit beside the turn caps
in [`CoordCaps`](./02-broker-and-security.md#default-caps--hard-ceilings-srctypests): turn
caps limit how often agents run, budgets limit what those runs spend. Source:
[`src/budget/`](../src/budget).

## Set a limit

Budgets are off until a person sets one. No broker method, MCP tool or plugin surface can
set or raise a limit.

| Where | How |
|---|---|
| Web host | `bun server.ts --run-token-budget 2000000 --run-cost-budget 5` |
| Daemon host | `dirijen agent daemon --run-token-budget 2000000 --run-cost-budget 5` |
| One run, on the web host | `PUT /api/coordination/runs/:rootId/budget` with `{ "tokens": 4000000, "costUsd": null }` |
| Embedding host | `service.budgets.setHostDefault(patch)`, `service.budgets.setRunBudget(rootId, patch)` |

- A flag sets the **host default**, the limit for every run without its own. It is stored
  in the state database and stays until another value replaces it: restarting without the
  flag, including a daemon that an agent's command auto-starts, keeps it. `off` removes it.
- A flag is applied only by the host that wins the host lock. A second daemon given a
  budget flag fails instead of reporting success.
- A run's own setting wins over the default. `"off"` lifts the limit for that run and
  `null` returns it to the default.
- There is no environment variable form, so a workspace `.env` cannot change a limit.
- The CLI refuses the flags inside an agent session (`DIRIJEN_AGENT_ID` set).

With `--no-auth`, any local process can call the web route, as it can every other route.

## What counts

Tokens are everything the provider reports as processed: input, output, cache reads and
cache writes. Cost is the harness's own USD figure.

Every participant of a root, at any depth, adds to that root's total, including the
coordinator's turns from the moment it joins the run. A run that an agent creates with
`runs.create` also bills the agent's own run, so opening a run is not a fresh allowance.
Runs a person creates are billed only to themselves.

Harnesses report usage differently. Each adapter package declares its `UsageProfile` on its
adapter definition (exposed through `AdapterInfo.usageProfile`), and coordination caches it
in [`UsageProfileRegistry`](../src/budget/profiles.ts):

| Adapter | Tokens | Cost |
|---|---|---|
| `claude`, `pi` | complete | reported per turn |
| `codex` | complete | not reported |
| `opencode` | only a turn's last model request | running session total |
| `agy` | complete | not reported |
| `commandcode` and any other id | unverified | unverified |

An embedding host can override any profile with `createCoordService({ usageProfiles })`.

## At the limit

A run at or past a limit starts no new agent and no new turn:

- `spawn` and `prompt` fail with `CoordError('BUDGET_EXCEEDED')` (HTTP 403, CLI exit 4).
- Queued participants stay `queued`; they are not failed.
- Wakes, including the coordinator's, stay pending and are delivered after a raise.
- A recipe that hits the limit leaves its run and running workers alone.
- One `run.budget` journal event and one inbox notice on the run say so.

Turns already running are **not** interrupted. They finish and are counted, so the total
can pass the limit by what was in flight. A prompt already queued inside a session, and a
person typing into a session, are not blocked either; their spend still counts.

Raising a limit starts the queued work and delivers the held wakes. Restarting the host
with a higher flag does the same.

## When a budget cannot be enforced

`status.tokens.enforcement` and `status.costUsd.enforcement` say how much to trust the
number:

| Value | Meaning |
|---|---|
| `enforced` | Every finished turn reported, from adapters with complete reporting |
| `partial` | Some spend is missing or unverified; the total is a lower bound |
| `unenforceable` | Nothing has been reported to compare with the limit |

`status.reasons` names the adapter or the number of silent turns. When a limited run stops
being fully enforced, a `run.budget` event with `status: "unenforced"` and an inbox notice
are added. Agents are still allowed to start.

Read the status with `dirijen agent run get <id>`, `GET /api/coordination/runs/:rootId/budget`,
or the `runs.get` broker method.

## Restarts

Each applied event moves a per-session cursor in the same transaction as the total, so a
replay after a restart or a lagged stream counts nothing twice. On boot the host replays
each participant session's retained history before anything queued can start.

Spend can be **missed**, not doubled: events the runtime had not written before a crash,
or history evicted before it was read. A stored budget row that cannot be read refuses new
work instead of counting from zero.

## Journal event

`run.budget` is a core event, so agents cannot emit it through `events.append`.

| `status` | Data |
|---|---|
| `exhausted`, `unenforced` | `runId`, `dimension` (`tokens` or `costUsd`), `used`, `limit`, `enforcement`, `reasons`, `message` |
| `updated` | `runId`, `tokens` and `costUsd` (the limits now in force), `actor` |

## Tests

[`test/budget.test.ts`](../test/budget.test.ts) runs the behaviour over a real runtime,
[`test/budget.property.test.ts`](../test/budget.property.test.ts) checks the accounting
rules, and [`formal/budget-accounting.tla.ts`](../formal/budget-accounting.tla.ts) models
replayed delivery.
