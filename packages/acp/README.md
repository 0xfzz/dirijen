# @dirijen/acp

> An ACP toolkit for wrapper authors. **Not part of the Dirijen Protocol.**

[ACP](https://agentclientprotocol.com) (JSON-RPC 2.0 over stdio) is one way a
harness can be driven. Some harnesses speak it, and over it a harness can ask
mid-turn. Whether to wrap a harness over ACP is the **wrapper's** decision, so the
transport lives here rather than in core. Core only sees the `AgentAdapter` this
package builds.

```ts
import { type AcpAdapterSpec, defineAcpAdapter } from '@dirijen/acp';

export const mySpec: AcpAdapterSpec = {
  id: 'mytool',
  name: 'My Tool',
  argv: ['mytool', 'acp'],
  probe: { binary: 'mytool' },
  auth: { allowed: ['api-key'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  attention: { structured: true },
};

export default defineAcpAdapter(mySpec);
```

`AcpAdapterSpec` extends `@dirijen/harness-kit`'s `BaseSpec` with what only ACP needs:
the command `argv`, in-band models (`models.session` / `models.set`), `modes`,
`fork` (e.g., `session/fork` or an extension method), `cancel`, the
question/permission readers on `attention`, and `timeouts` (`setupMs`, `controlMs`,
`cancelGraceMs`, `taskPollMs`, `compactTextMaxChars`, `holds`) plus inherited
`limits.transport`. Defaults preserve prior behavior (setup 30 s, control 10 s,
cancel grace from platform `DEFAULT_PROCESS_KILL_GRACE_MS` = 2 s, task poll 1 s,
holds 10 min subagent / 30 min background task, tail 150 ms / 3 s, compact text 4 KiB).
Session resume runs over JSON-RPC
(`session/resume` or `session/load` per `initialize` capabilities), not a CLI
`resumeArgv`.

Four more slots cover what a harness does **beyond** ACP v1, all as data:

- `markers` — a list of functions that recognise a vendor `session/update`
  (`compaction.marker` is the first one) and return typed events instead of
  leaving the frame as `raw`. A provider retry notice becomes a `retry` block.
- `clientMeta` — extra `initialize.clientCapabilities._meta`, announced verbatim.
  This is how ACP extensions are negotiated: the agent advertises a key in
  `agentCapabilities._meta`, the client opts in by repeating it.
- `subagents` — `{ method, frame }`: a harness that runs subagents as **child
  sessions** reports them on its own notification method, and `frame` maps one to
  the child's id plus events. The transport tags those events with `agentId`,
  opens/closes a `subagent` block, and — the reason it matters — keeps the turn
  open while a child is still live. `session/prompt` answers for the parent's
  execution, so without this a turn reported itself finished mid-run and the rest
  of the work surfaced in the next turn, out of context.
- `elicitations` — `{ capabilities, ask }`: the agent asks the CLIENT to fill a form
  and **blocks** on the answer (`elicitation/create`, ACP's port of MCP
  elicitation). `ask` maps the request onto a `form` attention draft; the answer
  goes back as `{ action: 'accept', content: { …values } }`, or `cancel` when nobody
  can answer — never silence, because the harness is waiting. Announcing
  `capabilities` in `initialize` is the whole opt-in: an agent that asked without it
  would have no way to know the client can show a form.

The harness's own vocabulary (question tools, permission field paths, config
options, native tool normalizers) stays in **its** wrapper's spec. `src/transport/` holds none.
`@dirijen/adapter-agy` and `@dirijen/adapter-opencode` (`opencodeAcpSpec`) are
worked examples.

Canonical tool activity is likewise plain spec data: `AcpAdapterSpec` inherits `tools?: ToolNormalizerSpec` from `BaseSpec` (`@dirijen/harness-kit`), and the ACP transport attaches `activity` to `tool.call`/`tool.result` via `normalizeToolEvent`. See [`@dirijen/harness-kit`](../harness-kit/README.md) and [`04 — Exec specs`](../protocol/docs/04-adapters.md#tool-normalization).

Shared pure helpers keep wrapper code from re-implementing ACP framing vocabulary:
`textsFromAcpUpdate` / `textFromAcpUpdate` extract `content` and `rawOutput` text for
vendor markers, `acpModelConfigOption` finds the model config option by id or category,
and `acpModeSetParams` / `acpModelConfigSetParams` / `acpInitializeParams` /
`acpSessionListParams` build standard method params. They are covered by
`test/update-text.test.ts`.

Long-lived sessions (`openAcpSession`) keep one process across turns; `setModel`
returns the harness's refreshed `config` options as live events so core publishes
the new model's effort catalogue immediately instead of queuing it for the next turn.

Depends on `@dirijen/protocol` (using `@dirijen/protocol/adapter`), `@dirijen/harness-kit`, and `@dirijen/platform` (plus `effect` and `valibot`). The ACP adapter builder uses harness-kit's shared adapter assembly factory, and `runAcp`/`openAcpSession` share one process-options mapper so one-shot and long-lived options cannot drift.

```bash
bun run test     # tsc (strict) + bun test: negotiation, handshake models, RPC/inbound/handshake, native sessions, and long-lived sessions
```
