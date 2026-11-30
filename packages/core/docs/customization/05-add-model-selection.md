# 05 — Add model selection

Let a caller pick a model, list what your harness offers, and refuse a typo
instead of silently running something else.

Two levels:

- **`select`** — your harness can *use* a model (most CLIs: a `--model` flag).
- **`list`** — you can *enumerate* models. Optional; without it a model cannot be
  validated, but it can still be selected.

The reference is [06 — Models](../06-models.md). This page is how to wire **your**
harness.

---

## 1. The minimum: make the model reach your CLI (T1, `@dirijen/exec`)

If your CLI takes a model flag, add one line in your `@dirijen/exec` `ExecAdapterSpec`:

```ts
launch: { model: { flag: '--model' } },
```

That is it. `capabilities.selectModel` is derived automatically, the flag is passed
**per turn** (exec harnesses start a fresh process each turn), and a requested model
now reaches your CLI. Verified shape:

```ts
await dirijen.sessions.setModel(id, 'fast-1');
await dirijen.sessions.prompt(id, 'hi');          // your CLI receives --model fast-1
await dirijen.sessions.prompt(id, 'hi', { model: 'deep-2' });  // this turn only
```

Without this, a requested model would be **ignored** — so core refuses it instead
(`MODEL_UNSUPPORTED`). Never leave `selectModel` falsely `true`: a silent ignore is
the exact bug the feature exists to prevent.

---

## 2. Let callers list models (T1)

Two shapes, both pure data.

### From a command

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

`parse` receives the **whole stdout** and returns the models. Non-matching lines
(banners, blanks) are skipped. Real, verified readers:

| Harness | Command | `parse` reads |
|---|---|---|
| `agy` | `agy models` | `id\tname` lines — tab-separated |
| `opencode` | `opencode models` | the whole trimmed line as the id |

> The `opencode` reader takes the **whole trimmed line**, because real ids contain
> spaces (`omniroute/aihorde/AAM XL`). A "safer-looking" pattern silently dropped
> 113 of 2075 models. Test your `parse` against real output.

### From the session handshake (ACP, via `@dirijen/acp` + `@dirijen/exec` readers)

```ts
import { get, str } from '@dirijen/exec';

models: {
  session: {
    list: (result) => get(result, 'models', 'availableModels') as unknown[] | undefined,
    id: (element) => str(get(element, 'modelId')),
    name: (element) => str(get(element, 'name')),
    current: (result) => str(get(result, 'models', 'currentModelId')),
  },
}
```

These are functions, so any shape works (including ACP `configOptions`). The element
matching `current` is marked `default`.

### Switching inside a live session (ACP, via `@dirijen/acp`)

```ts
models: {
  set: {
    method: 'session/set_model',
    params: ({ session, model }) => ({ sessionId: session, modelId: model }),
  },
}
```

`params({ session, model })` receives the current session id and target model id and
returns the JSON-RPC params directly (sent when establishing or reopening a session
in `openAcpSession`, and on every `runAcp` turn because a fresh process forgets earlier
switches — verified against `agy`, which reverts after `session/load`).

---

## 3. In a TypeScript adapter (T2)

Implement `models()` and set `selectModel`:

```ts
defineAdapter({
  // …
  capabilities: { streaming: true, selectModel: true },

  // Optional: makes the list available for UI + validation.
  async models() {
    const stdout = await runAndCapture(['muse', 'models', '--plain']);
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [id, ...rest] = line.split('::');
        return { id: id!.trim(), ...(rest.length ? { name: rest.join('::').trim() } : {}) };
      });
  },

  async *run(opts) {
    const argv = ['run', '--json'];
    if (opts.model) argv.push('--model', opts.model);   // thread it yourself
    // …
    yield { type: 'session.started', sessionId: id, ...(opts.model ? { model: opts.model } : {}) };
  },
  // …
});
```

Verified against a T2 adapter:

```
info.models:  {"selectable":true,"listable":true}
list:         [{"id":"fast-1","name":"Fast"},{"id":"deep-2","default":true}]
turn:         model=fast-1
bad model ->  MODEL_UNKNOWN | See adapters.models('hasmodels') for the 2 available.
```

Three things to get right:

1. **`selectModel: true`** — otherwise a requested model is refused. Set it only if
   `run()` really honours `opts.model`.
2. **Report it back.** Put the model the harness *reported* on `session.started`
   so `session.activeModel` is truthful (aliases, defaults). Echoing what was
   requested is not the same fact.
3. **Thread `opts.model` yourself** — core does not inject flags into a T2 adapter.

---

## 4. What core does with your declaration

| You declare | Core does |
|---|---|
| a launch model flag **or** `models.set` | `selectable: true` — a request reaches the harness |
| neither | `selectable: false` — a request is `MODEL_UNSUPPORTED` |
| `models.list` **or** `models()` | `listable: true` — the list is fetchable |
| a list **and** a bad id | `MODEL_UNKNOWN` with "did you mean" suggestions |
| no list | any id passes (we cannot list ≠ none exist) |
| the harness rejects the id itself | `MODEL_REJECTED` |

An **empty or unknown list never blocks** a model: *"we could not list"* must not
become *"you may not use it"*. That is why legacy `codexSpec` accepts any id its
CLI does (no listing command), while `agy`, `opencode`, `claude` (`models.known` on
`claudeSpec`), and `codex` (`model/list` on `createCodexAppServer()`) validate against
their lists.

Caching: lists are held **in memory only** and refreshed on demand
(`adapters.models(id, { refresh: true })`). Nothing is persisted — lists change
with the harness version and the account.

---

## 5. Recording which model ran

You get this by reporting, not by bookkeeping:

| Field | Set from |
|---|---|
| `session.model` | the caller's selection (persisted) |
| `session.activeModel` | `session.started.model` you emitted |
| `turn.model` | the same, per turn |
| `message.model` | the same, per assistant message |

So emit the model the harness *actually* announces:

```ts
yield { type: 'session.started', sessionId, ...(reportedModel ? { model: reportedModel } : {}) };
```

Leave it out when the harness does not say; core then falls back to the requested
model for `turn.model`, and omits it rather than guessing.

---

## 6. CLI (`@dirijen/cli`)

```bash
dirijen --adapter ./muse-spec.ts models muse            # your list, default marked with *
dirijen --adapter ./muse-spec.ts model <session> fast-1 # select for future turns
dirijen --adapter ./muse-spec.ts model <session> default
```

---

## 7. Checklist

- [ ] `selectModel` reflects reality (or a launch flag / `models.set` exists)
- [ ] `run()` passes `opts.model` to the CLI
- [ ] `session.started` carries the **reported** model, when the harness says it
- [ ] the list command's `parse` is tested against real output (spaces, banners)
- [ ] ACP: `models.set` applies reliably across reopens and one-shot turns
- [ ] a bad id throws `MODEL_UNKNOWN`

Worked examples and the full test battery are in [06 — Models](../06-models.md).