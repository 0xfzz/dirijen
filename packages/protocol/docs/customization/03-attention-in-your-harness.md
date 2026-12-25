# 03 — Attention in your harness

An agent does not only produce text. It stops and asks: *may I run this?*, *which
database?*, *here is my plan — approve it?*. Core models all of that as **one
event** and **one operation** ([05 §2](../05-lifecycle-and-attention.md#2-attention-one-event-one-operation)).

This page is how *your* harness participates.

---

## 1. Two questions to answer first

| | |
|---|---|
| **Can your harness ask mid-turn?** | If it has no request/response channel while running, it **cannot** ask. Say so (`structured: false`) and skip to [§5](#5-when-your-harness-cannot-ask). |
| **When it asks, does the turn keep running?** | A *permission* prompt usually **blocks** until answered. A *question* is often asked and the turn then **ends** — `turn-ending`. Getting this wrong breaks one of them. |

`agy` is the proof of why this matters: `session/request_permission` **blocks**,
while its `ask_question` tool is emitted as an ordinary tool call and the turn
**ends**. The answer to the second is the *next* turn, not a reply inside this one.

---

## 2. Declaring that you can ask

```ts
defineAdapter({
  // …
  attention: {
    structured: true,                 // a real request/response channel exists
    kinds: ['permission', 'question'],
    outcomes: ['selected', 'approved', 'rejected', 'cancelled', 'deferred', 'timed_out'],
    persistence: 'none',              // who remembers "always allow" — the HARNESS, never us
    policyBinding: false,             // a native allow/deny config exists?
    policyIntercept: true,            // can we decide mid-flight?
  },
  // …
});
```

`structured: true` is what makes core hand you the `onRequest` channel. With
`structured: false`, `onRequest` is **not provided** and core will not deliver a
request you cannot honour.

For a spec, the same thing is `attention: { structured: true }` in the spec
([04 §5](../04-adapters.md#5-attention--asking-or-declaring-you-cannot)).

---

## 3. Asking: `onRequest`

Inside `run()`, when your harness asks, build a **draft** and await the outcome:

```ts
const outcome = await opts.attention.onRequest!({
  kind: 'permission',
  title: 'Run a command?',
  detail: 'rm -rf /tmp/scratch',
  canDefer: false,
  meta: { tool: 'Bash', command: 'rm -rf /tmp/scratch' },   // for policy matching
  options: [
    { id: 'yes', label: 'Allow once', kind: 'allow_once' },
    { id: 'no', label: 'Reject', kind: 'reject_once' },
  ],
});
// outcome: AttentionOutcome — e.g. { type: 'selected', optionId: 'no' }
```

Then send the outcome back to your harness in **whatever form it speaks**.

What core did for you before your `await` returned:

1. assigned `id`, `sessionId`, `generation`, `createdAt`;
2. recorded it (idempotent, generation-guarded);
3. moved the session to **`blocked`** (a UI sorts it first);
4. tried a **policy** answer, then a human, then `onNoAnswer` on timeout — so the
   `await` **cannot hang** when `interactive: false`.

Verified end-to-end with a structured T2 adapter plus this policy:

```json
[
  { "match": { "command": "rm -rf *" }, "action": "reject_once" },
  { "match": { "kind": "permission" }, "action": "allow_once" }
]
```

```
[info] policy answered attention  requestId=att_1 action=reject_once matched="command=rm -rf *"
adapter received: decision: selected:no
```

Note what happened: the policy decided *reject*, and core **bound it to your
harness's own option id** (`no`) rather than inventing one. That binding is
`bindOutcome()` — you never map our vocabulary onto your harness's; you provide
`options` with `kind` set, and core picks the one matching the decision.

### The draft, in full

```ts
interface AttentionRequestDraft {
  id?: string;                    // optional; core assigns one if absent
  kind: 'permission' | 'question' | 'form' | 'plan' | 'auth' | 'trust' | 'limit';
  title: string;
  detail?: string;                // human text; escape it on display
  options?: AttentionOption[];    // permission / plan / limit
  questions?: Question[];         // question
  schema?: unknown;               // form — a JSON Schema
  url?: string;                   // auth
  canDefer: boolean;              // may this go unanswered without killing the turn?
  behaviour?: 'blocking' | 'turn-ending';   // omit for blocking
  meta?: { tool?: string; command?: string; path?: string };   // for policy
  native?: unknown;               // your raw payload; core never trusts it
}
```

`meta` is what makes policy useful: a rule matching `command = "rm -rf *"` can only
fire if you put the command there.

---

## 4. Blocking vs turn-ending

| | `behaviour` | What your `run()` does |
|---|---|---|
| **permission** | omit (or `'blocking'`) | `await onRequest(...)`, then continue the turn with the outcome |
| **question the harness ends on** | `'turn-ending'` | raise it, get `deferred` back, and **finish the turn** |

```ts
// turn-ending: ask, then END. The answer is the next turn.
const outcome = await opts.attention.onRequest!({
  kind: 'question',
  behaviour: 'turn-ending',
  title: 'Which database?',
  canDefer: true,
  questions: [{
    id: 'q1',
    prompt: 'Which database would you like to use?',
    options: [{ id: '1:SQLite', label: 'SQLite' }, { id: '1:Postgres', label: 'Postgres' }],
    multi: false,
  }],
});
// outcome.type === 'deferred'  →  the request STAYS pending
yield { type: 'turn.completed', stopReason: 'end_turn' };
```

Core then leaves the session **`blocked`** with the request pending. That state is
*promptable* — the answer is the next prompt — which is why a turn-ending ask is
not a deadlock. A UI shows it; a policy can answer it; `deferred` is never treated
as "the user said no".

If you mark a blocking ask as `turn-ending`, the session looks answerable while
your turn is still waiting. If you mark a turn-ending ask as blocking, core waits
on a turn that has already finished. This is the single most consequential field
for attention — declare it honestly.

---

## 5. When your harness cannot ask

One-shot `exec`-mode CLIs with no approval channel at all (`opencode run`,
`codex exec`) declare:

```ts
attention: { structured: false, onNoAnswer: 'deny' },   // onNoAnswer REQUIRED (C11)
```

or, in TS:

```ts
attention: { structured: false },   // and no onRequest is ever handed to you
```

Rules core enforces for a non-structured adapter:

- it **MUST NOT** emit a request it cannot deliver — an attempted
  `permission_request` becomes `raw`, not a request;
- a session created without an answer policy **throws `POLICY_REQUIRED`** — silence
  is not an answer;
- with `interactive: false` and no policy, `onNoAnswer` applies **immediately**, so
  a script never hangs.

If your harness has **native** allow/deny configuration instead (a flag, a config
file), declare it and core will pre-set it rather than intercept:

```ts
attention: { structured: false, onNoAnswer: 'deny', policyBinding: true },
```

---

## 6. The five rules you inherit

Your requests get these for free; you do not implement them, and you should not
try to work around them ([05 §2](../05-lifecycle-and-attention.md#the-five-answering-rules)):

1. **Idempotent, first-wins** — a second answer returns `already_answered`.
2. **Generation-guarded** — a stale answer is `stale_generation`, never applied.
3. **An agent cannot answer its own request.**
4. **`cancelled ≠ rejected`** — collapsing them persists denials the user never chose.
5. **A request that cannot be delivered is never raised.**

---

## 7. The vocabulary lives in the adapter, never the transport

If your harness asks, an ACP spec (`@dirijen/acp`, using `get`/`str` helpers from
`@dirijen/exec`) can describe it instead of coding it — that is what keeps the ACP
transport free of vendor vocabulary. The recognition paths live in the wrapper spec:

```ts
import { get, str } from '@dirijen/exec';

attention: {
  structured: true,
  question: (update) => {
    if (get(update, 'name') !== 'ask_question') return null;
    // …build the draft: questions from args.questions, behaviour 'turn-ending'
    return draft;
  },
  permission: {
    detail: (toolCall) => str(get(toolCall, 'args', 'CommandLine')),
    command: (toolCall) => str(get(toolCall, 'args', 'CommandLine')),
    path: (toolCall) => str(get(toolCall, 'args', 'Path')),
  },
}
```

That is how `agy` is supported (`packages/adapter-agy/src/agy.ts`), verified by
`packages/adapter-agy/test/question.test.ts` (`Q1` and `Q2`).

---

## 8. Checking it

| Check | Proves |
|---|---|
| C11 | a non-structured adapter declares `onNoAnswer` and never emits a request |
| C12 | with nobody to answer, the turn **terminates** instead of hanging |
| C13 | answering twice → `already_answered` |
| C14 | a stale `generation` → `stale_generation` |
| C15 | an answer from inside the session is rejected |
| C16 | `cancelled` and `rejected` stay distinguishable |
| C17 | a pending request expires rather than staying actionable |

`packages/runtime/test/attention.test.ts` drives the C12–C17 checks against a fake harness
(the conformance runner reports the `C12–C18` group as one skip). A worked,
**verified** live loop (agy) is in [`@dirijen/adapter-agy`'s README](../../../adapter-agy/README.md).