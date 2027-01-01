# Delegation

A delegation hands one task from a chat to another chat that already exists. It is not a spawn: nothing is created, no run is joined, and the target keeps its own model and permission mode.

## Hand-over

The person names the other chat; this chat's agent does its own part first, then writes the task.

```mermaid
sequenceDiagram
    actor P as Person
    participant S as Source chat
    participant D as Dirijen
    participant T as Target chat

    P->>D: message naming the target
    D->>D: add task (planned)
    D->>S: message plus <dirijen_delegation_handover>
    S->>P: questions, over as many turns as needed
    S->>D: agent_delegate (to, brief)
    D->>T: brief, when the target is idle
    T-->>D: turn finished
    D-->>P: card shows the result
```

The note is repeated on each of the person's later prompts while a task is `planned`, so a long interview does not lose it. A prompt that is refused leaves no task waiting, and a chat whose harness has no MCP support cannot name a target.

## Lifecycle

```mermaid
stateDiagram-v2
    [*] --> planned: a chat is named
    [*] --> submitted: sent with its brief
    planned --> submitted: the agent hands over
    planned --> canceled: person removes it
    submitted --> working: turn starts
    submitted --> rejected: target missing, archived or refusing
    submitted --> canceled: person cancels
    working --> input_required: permission or question
    input_required --> working: answered
    working --> completed: turn succeeds
    input_required --> completed: turn succeeds
    working --> failed: turn errors or is interrupted
    input_required --> failed: turn errors or is interrupted
    working --> canceled: person cancels
    input_required --> canceled: person cancels
```

The transition table is [`src/delegation/state.ts`](../src/delegation/state.ts), checked by [`formal/delegation.tla.ts`](../formal/delegation.tla.ts).

## Behaviour

| Case | What happens |
|---|---|
| Agent delegates to a chat that was not named | Refused. Each naming allows one hand-over. |
| Agent never hands over | The task stays `planned` until the person removes it. |
| A chat that is doing a delegated task delegates | Refused, so tasks cannot chain or loop. |
| Target is busy | The brief waits in `coord_delegations` as `submitted` and is sent when the turn ends. It is not put in the runtime's prompt queue, which cannot drop one entry and does not survive a restart. |
| Several tasks for one target | One at a time, oldest first. |
| Result | The delegated turn's final reply, cut to 4,000 characters with a pointer to the full turn. |
| Source chat's next prompt | Carries unused results as untrusted data (`<dirijen_delegation_results>`). A prompt the runtime refuses gives them back. |
| Cancel | Drops an unsent brief, or interrupts only the delegated turn. |
| Restart | Open tasks are rebuilt from the table. The prompt's request id shows whether a brief was already sent, so it is not sent twice. |
| Include context | The target gets the source chat as an explicit recall reference. |
| Repeat request | `clientRequestId` makes create idempotent. |

## Surface

`service.delegations` (`DelegationService`): `plan`, `handOver`, `planned`, `create`, `get`, `list`, `cancel`, `takeResults`, `releaseResults`, `subscribe`, `recover`.

| Caller | Entry point | May do |
|---|---|---|
| Agent | `delegations.handover` broker method: MCP tool `agent_delegate`, or `dirijen agent delegate` | Give a `planned` task its brief. The source chat comes from the lease, never from an argument. |
| Person (web host) | A prompt whose `agent-session` reference carries `data.handOver` | Plan a task. |
| Person (web host) | `POST`, `GET /api/coordination/delegations`, `POST /api/coordination/delegations/:id/cancel` | Send a brief directly (the card's Retry), list and cancel. |

An agent cannot create a task, and delegations are not billed to a run budget.

Limits: no delegation chains, and no delegation to a chat on another machine.
