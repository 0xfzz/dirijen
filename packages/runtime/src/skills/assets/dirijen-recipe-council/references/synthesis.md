# Council — Synthesis and Verdict Contract

Load this reference before writing `{{state_prefix}}:verdict` and before
answering the user.

## Inputs to synthesize

Read the actual debate, not just summaries:

```js
agent_channel({ action: "read", channel: "{{channel}}", threadId: "<threadId>", limit: 200 })
agent_state({ action: "list", rootId: "{{root_id}}", prefix: "{{state_prefix}}:round:" })
agent_status({ rootId: "{{root_id}}" })
```

- Confirm every configured round was completed and snapshotted; if a round is
  missing/incomplete, either run it or report the council as partial — do not
  claim a full council.
- Refresh channel reads with `afterSeq` if there are many messages; make sure
  later rounds are included.

## Synthesis checklist

1. **Topic and question**: restate the decision/topic accurately from the run.
2. **Per-peer positions**: identify each peer's main claims, recommendations,
   and objections using their channel posts.
3. **Consensus**: list points with genuine agreement across peers. Do not
   manufacture consensus from silence or a single post.
4. **Disagreements/dissent**: record unresolved points, minority positions,
   and tradeoffs. Include which peer held each position.
5. **Decision/recommendation**: state a clear recommendation and rationale tied
   to the debate (if the council's role was advisory, make clear it is a
   recommendation).
6. **Open questions / confidence**: note missing evidence, weak assumptions,
   tie votes, or follow-ups.
7. **Evidence pointers**: reference round numbers, peer names/participant ids,
   and channel message ids when available. Do not invent message ids or
   citations.

## Verdict state contract

Write the final verdict to `{{state_prefix}}:verdict`:

```js
agent_state({
  action: "put",
  key: "{{state_prefix}}:verdict",
  rootId: "{{root_id}}",
  value: {
    topic: "<topic>",
    consensus: ["<agreed point>"],
    disagreements: [
      { point: "<unresolved issue>", positions: ["<peer-1: ...>", "<peer-2: ...>"] }
    ],
    recommendation: "<clear recommendation>",
    rationale: "<why, grounded in channel debate>",
    openQuestions: ["<optional follow-up>"],
    references: [
      { peerId: "<id1>", name: "peer-1", rounds: [1, 2] },
      { peerId: "<id2>", name: "peer-2", rounds: [1, 2] }
    ]
  }
})
```

Then emit `recipe.council.synthesized` with
`agent_event_emit({ type: "recipe.council.synthesized", rootId: "{{root_id}}", data: { rounds, recommendation } })`
if not already emitted. Only registered `recipe.*` namespace event types are
accepted.

## Final user answer

- Lead with the recommendation/decision and confidence.
- Summarize consensus and dissent accurately (name the split if there is one).
- Mention peers/rounds run and any missing/aborted rounds.
- Point to `{{state_prefix}}:round:<r>` and `{{state_prefix}}:verdict` for
  traceability.
- If the council could not complete (deadline/peer failure), say so plainly
  and report partial findings instead of inventing a verdict.

Synthetic example:

> Recommendation: adopt an opaque cursor with server-side validation
> (consensus from peer-1 and peer-2; peer-2 flagged token revocation as an open
> concern). Round 1 fixed the validation boundary; Round 2 converged on opaque
> cursors over signed cursors. Verdict stored at
> `recipe:run_1:verdict`; round snapshots at `recipe:run_1:round:1` and
> `:round:2`.
