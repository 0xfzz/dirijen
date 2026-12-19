# `@dirijen/coordination`

Composable, harness-agnostic coordination primitives (`P1`–`P9`) above `@dirijen/protocol` and `@dirijen/platform`:

- **P1 Participant:** Addressable agent identities bound to Dirijen sessions and explicit `(adapterId, model, costTier)` targets.
- **P2 Mailbox:** Durable address-to-address messages (`instruction`, `question`, `answer`, `progress`, `report`, `escalation`, `notice`) with CAS first-answer-wins `reply`.
- **P3 Journal & Wait:** Append-only ordered coordination events (`coord_events`) with replay-safe zero-polling `wait` and `subscribe`.
- **P4 Broker & Transport:** Single-writer NDJSON-over-socket RPC host (`coord.sock`, `coord-host.json`, `coord.token`) shared by `dirijen-web` and `dirijen agent` CLI calls.
- **P5 Authority & Lease:** Scoped `drj_coord_*` / `drj_agent_*` bearer tokens, monotonic scope/cap/`maxCostTier` attenuation, multi-hop descendant verification, and env sanitization.
- **P6 Workspace Lease:** Optional isolated git worktrees under `.dirijen/worktrees/<rootId>/<slug>` with base-relative `diff` and serialized `integrate`.
- **P7 Watch & Settle:** Runtime event subscription, guarded implicit turn-end harvest, timeouts, crash reconciliation, and FIFO queue promotion.
- **P8 Attention Bridge:** Maps runtime `AttentionRequest`s into mailbox `escalation`s with delegation policy enforcement.
- **P9 Agent Catalog:** Three-tier (`db < user < workspace`) model-bound profiles with capability routing and `CostTier` budget guardrails.
- **Reference Recipes (`src/recipes/`):** `runOrchestrator`, `runCouncil`, `runWorkflow`, and `runPairReview` composed solely from public primitive ports.
