# Formal models: `pull-request`

Run from the repository root (Node 26 required, see [`FORMAL.md`](../../../FORMAL.md)):

```bash
bun run formal plugins/pull-request/formal
```

| Model | Kind | Covers | Properties | Bounds |
|---|---|---|---|---|
| `confirmation` | `DIRECT` | [`src/confirmation.ts`](../src/confirmation.ts) | `onlyTheReviewedRequestIsSent`: a moved head, another repository, an unsafe or identical base, or a bad title never passes the gate. | 2 commits, 2 repositories, 3 base names, 3 titles |

No result is recorded yet: the model has not been run. The `git`/`gh` processes and the order
of calls are covered by [`test/pull-request.test.ts`](../test/pull-request.test.ts), not here.
