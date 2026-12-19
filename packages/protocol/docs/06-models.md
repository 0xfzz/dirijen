# 06 — Models

Choose, list, validate, refuse and record which model a harness runs. Everything
harness-specific — the command, the output format, the JSON-RPC method name and its
parameters — is **declared in that harness's TypeScript**. No generic code names a
harness.

---

## 1. Using it

```ts
await dirijen.adapters.models('agy');                          // [{ id, name, default? }]
await dirijen.adapters.models('agy', { refresh: true });       // re-run the list command

await dirijen.sessions.setModel(id, 'gemini-3.8-flash-low');   // future turns; persisted
await dirijen.sessions.prompt(id, text, { model: 'x' });       // this turn only
await dirijen.sessions.setModel(id, null);                     // back to the harness default
```

CLI (`@dirijen/cli`, passing `--adapter` or `DIRIJEN_ADAPTERS`):

```bash
dirijen models agy                 # list, marking the current/default model with *
dirijen models opencode --refresh
dirijen model <session>            # show the selection
dirijen model <session> gemini-3.8-flash-low
dirijen model <session> default    # clear it
```

`adapters.models()` returns **`[]` for "unknown"**, not for "none". An adapter
that cannot list models is not an adapter with zero models.

---

## 2. Where each thing comes from

| What | Declared by | Mechanism |
|---|---|---|
| **Select (exec)** | `launch.model = { flag: '--model' }` (`@dirijen/exec`) | the flag is passed **per turn** — exec harnesses start a new process every turn, so a per-turn model is a real model change (or sent in-band via session stdin) |
| **Select (in-band)** | a wrapper's own spec, e.g. `@dirijen/acp`'s `models.set` | a JSON-RPC method + a `params` function |
| **List** | `models.list` or `models.known` (`@dirijen/exec`) | a command + `parse` function, or a curated static catalogue |
| | or a wrapper's `models.session` (`@dirijen/acp`) | reader functions into the session-handshake result |
| **Validate** | (inferred) | against the known list, when there is one |
| **Refuse** | `capabilities.selectModel` | `MODEL_UNSUPPORTED` — never a silently ignored model |
| **Record** | (automatic) | `session.model`, `session.activeModel`, `turn.model`, `message.model` |

---

## 3. Declaring it per harness

### `models.list` and `models.known` (`@dirijen/exec`) — run a command or declare a catalogue

```ts
models: {
  list: {
    args: ['models'],
    parse: (stdout) =>
      stdout
        .split(/\r?\n/)
        .map((line) => /^(\S+)\t+(.+)$/.exec(line))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => ({ id: m[1].trim(), name: m[2].trim() })),
  },
}
```

`parse` receives the **whole stdout** and returns the models, so there is no pattern
to keep in core and nothing stringly-typed: the reader is a function you can test
against real output. Lines that are plainly not models — banners like `Fetching...`,
progress messages, blank lines — are skipped rather than guessed at, and duplicates
by id are collapsed. `timeoutMs` bounds a slow CLI (default 30 s; stdout is capped
at 1 MiB).

Real examples, verified:

| Harness | Command | `parse` reads |
|---|---|---|
| `agy` | `agy models` | `id\tname` lines — tab-separated |
| `opencode` | `opencode models` | the whole trimmed line as the id |

> The `opencode` reader deliberately takes **the whole trimmed line** as the id:
> some real ids contain spaces (`omniroute/aihorde/AAM XL`). A stricter pattern
> silently dropped 113 of 2075 models. That is why the parse is a function you can
> test against real output, rather than a pattern hidden in core.

### `models.session` — read the handshake

For a harness that reports its models when a session is created (ACP
`session/new` / `session/load`). This is an `@dirijen/acp` spec field, not core's:

```ts
models: {
  session: {
    list: (result) => get(result, 'models', 'availableModels') as unknown[] | undefined,
    id: (element) => str(get(element, 'modelId')),
    name: (element) => str(get(element, 'name')),
    current: (result) => str(get(result, 'models', 'currentModelId')),
  },
}
```

`list` returns the array, `id`/`name` read one element of it, and `current` is the
model the harness is actually on. The current one is marked `default` in the result.
They are functions, so **any shape** works — camelCase, nested, arrays — with no path
language in core.

### `models.set` — switch inside a session (`@dirijen/acp`)

```ts
models: {
  set: {
    method: 'session/set_model',
    params: ({ session, model }) => ({ sessionId: session, modelId: model }),
  },
}
```

`params({ session, model })` receives both and returns the request params, so the
shape and the types are exactly what you return — there is no placeholder
substitution and no string templating. Nothing checks that you used `model`: if you
forget, the switch simply does not happen, which is why the tests replay a real
handshake rather than trusting the spec.

**Re-sent every turn**, on purpose: a fresh harness process does not remember an
earlier switch. Verified against `agy`: after `session/load` in a new process it is
back on its own default, so without re-sending, only the first turn would honour
the selection.

---

## 4. Validation and the three refusals

### `MODEL_UNSUPPORTED` — the adapter cannot select

If an adapter declares no way to select a model, a requested model would be
**silently ignored** — the exact bug this feature exists to fix. Instead:

```ts
capabilities.selectModel === false  →  MODEL_UNSUPPORTED
```

`selectModel` is derived automatically: for a spec it is `true` iff the
spec declares a launch model flag (exec), or (for an ACP wrapper) a `models.set`. A
hand-written adapter can set it explicitly (defaults from `defineAdapter` leave it
`undefined` = "the adapter handles `RunOptions.model` itself").

Checked at `create()`, at `setModel()`, and at `prompt({ model })` — **before** any
state changes, so a refused model never half-starts a turn.

### `MODEL_UNKNOWN` — not in the list

When a list **is** known and the requested id is not in it:

```ts
await dirijen.sessions.setModel(id, 'opencode/deepseek-v4.1-flash-fre');
// MODEL_UNKNOWN: model 'opencode/deepseek-v4.1-flash-fre' is not offered by adapter 'opencode'
```

An **empty or unknown** list always passes: *"we could not list"* must never block
a model the harness would accept. So legacy `codexSpec` (no `models`) passes any id
through unvalidated, while `agy`, `opencode`, `claude` (`models.known` in `claudeSpec`),
and `codex` (`model/list` in `createCodexAppServer()`) validate against their lists.

### `MODEL_REJECTED` — the harness refused it

If the list is not yet known (no handshake has happened) and the harness itself
rejects the model, that is a transport error, surfaced as a typed error rather
than a silent default:

```
the harness rejected model 'gamma': no engine gamma
```

---

## 5. Recording what actually ran

Four places, so a UI can always say *which model answered*:

| Field | Meaning |
|---|---|
| `session.model` | what you **selected** (persisted) |
| `session.activeModel` | what the harness **reported** it is actually on — may differ (aliases, defaults) |
| `turn.model` | the model this turn ran on (reported, else requested) |
| `message.model` | on every assistant message in the transcript |

`setModel` also appends a durable **`session.model`** runtime event, so the change
survives a restart and appears in the event log. A per-turn override does **not**
change `session.model`.

Live example (`agy`):

```
turn1 model: gemini-3.8-flash-low | active: gemini-3.8-flash-low | "pong"
turn2 (override) model: gemini-4-hydrogen-low | session.model still: gemini-3.8-flash-low
transcript: user, assistant@gemini-3.8-flash-low, user, assistant@gemini-4-hydrogen-low
```

`activeModel` is set from what `session.started` reports, so the field means
"reported", never "requested". It describes the turn that produced it: changing
`session.model` clears it, because a previous turn's report is no longer a claim
about the next turn. The next `session.started` fills it again.

The same applies to `session.usage.contextWindow`: the window belongs to the
model, so a model switch drops it while keeping the occupancy figure. A harness
that knows the new model reports its window on the next turn; a client that shows
the meter must not keep displaying the old model's denominator.

---

## 6. Caching

Model lists are cached **in memory** per adapter. `refresh: true` re-runs the list
command. Nothing is persisted: lists change with the harness version and the
account, so a stale on-disk cache would mislead — the first list after a restart
runs the command again (`opencode models` takes ~2 s).

A list learned from a **handshake** is also cached, but **only** when the adapter
has no declared `models.list`. A real list command always wins over handshake
learnings.

---

## 7. How it is proven harness-agnostic

Synthetic harnesses that share **no** conventions with each other or with any
real one, driven through the same code. A fake `defineAdapter` fixture lives in
core's `packages/runtime/test/models.test.ts` (testing selection, per-turn override, `MODEL_UNKNOWN`,
`MODEL_UNSUPPORTED`, and persistence across restart), while `macp` lives in `@dirijen/acp`'s
`test/models.test.ts`:

| Harness | Selects with | Lists with | Handshake shape |
|---|---|---|---|
| fake `defineAdapter` (`core`) | adapter `run` / `models` | `['alpha', 'beta']` | — |
| `macp` (`@dirijen/acp`) | `x/choose_engine` | — | `.catalog.items[]` with `{ key, label }`, current at `.catalog.active` |

The **real recorded `agy` and `opencode` handshakes**, replayed through the actual
adapter specs, are tested in `@dirijen/adapter-agy` and `@dirijen/adapter-opencode`.
