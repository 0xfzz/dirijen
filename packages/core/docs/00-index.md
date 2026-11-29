# @dirijen/core — documentation

The detail lives here. The [README](../README.md) is the concept and
[AGENTS.md](../AGENTS.md) is the boundary; these are the reference.

| Doc | What is in it |
|---|---|
| [01 — Concepts](./01-concepts.md) | The mental model: the protocol and its wrappers, the four unifications, the three wrapper tiers, the five patterns, the source layout. **Start here.** |
| [02 — API reference](./02-api.md) | Interface B — `createDirijen`, `sessions`, `attention`, `policy`, `events`, `adapters`, `models`, the runtime event stream, error codes, `runOnce`, the CLI. |
| [03 — The adapter contract](./03-adapter-contract.md) | Interface A — the `AgentAdapter` port every wrapper implements, the 15 frozen events, capabilities, auth, attention capabilities, tier T0/T1/T2, the conformance battery, and the harness-agnosticism guarantee. |
| [04 — Exec specs (T1)](./04-adapters.md) | Every exec spec key, with examples. How a wrapper describes an NDJSON CLI in one typed spec. |
| [05 — Lifecycle & attention](./05-lifecycle-and-attention.md) | The state machine, the attention model, blocking vs turn-ending, the generation guard, no-answer policy, OSC 7501, the policy engine. |
| [06 — Models](./06-models.md) | Listing, selecting, validating, refusing and recording models — declared per harness. |
| [07 — Operations](./07-operations.md) | Persistence, locking, process-tree guarantees, the compliance footer, testing and fixtures, and the honest limitations list. |
| [08 — Field notes](./08-field-notes.md) | What real CLIs taught the protocol. Each harness's own notes and verified version live in its wrapper's README. |
| **[Customization](./customization/00-index.md)** | **How to write a wrapper** — an exec spec, a T2 TypeScript adapter, attention, models, packaging, testing, troubleshooting. |

## Conventions in these docs

- **Verified** means it was run against the real binary and the version is named.
- Paths are relative to `packages/core/`.
- `ch. N §N` refers to the design PRDs, which are kept outside this repository.
