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

`AcpAdapterSpec` extends `@dirijen/exec`'s `BaseSpec` with what only ACP needs:
the command `argv`, in-band models (`models.session` / `models.set`), `modes`,
`fork` (e.g., `session/fork` or an extension method), `cancel`, and the
question/permission readers on `attention`. Session resume runs over JSON-RPC
(`session/resume` or `session/load` per `initialize` capabilities), not a CLI
`resumeArgv`.

The harness's own vocabulary (question tools, permission field paths, config
options) stays in **its** wrapper's spec. `src/transport/` holds none.
`@dirijen/adapter-agy` and `@dirijen/adapter-opencode` (`opencodeAcpSpec`) are
worked examples.

Depends on `@dirijen/core` (using `@dirijen/core/adapter`) and `@dirijen/exec`.

```bash
bun run test     # tsc (strict) + bun test: negotiation, handshake models, RPC/inbound/handshake, native sessions, and long-lived sessions
```
