# Bug-fix plans

**No fix is proposed before the cause is found and shown.** The reviewer should see what is broken, why, what will change, and what must not. Full worked example: [examples/bug-fix.md](examples/bug-fix.md).

## Investigate

1. **Reproduce it.** Exact steps or a script, and what you saw. Cannot reproduce: say so, gather more (logs, versions, inputs), and ask. Do not guess.
2. **Read the whole error** and check what changed recently.
3. **Compare with a case that works** and list every difference.
4. **One hypothesis at a time:** "X is the cause because Y". Test it with the smallest possible probe, outside the repository.
5. **Follow the data back** to where it first goes wrong. Fix there, not where it shows.
6. **Sweep for the same cause.** Search every sibling: other adapters, screens, routes, platforms, and copies of the code. One report usually means a class of bugs.

## "What changes" blocks

### Reproduce

| Step | Do | You see |
|---|---|---|
| 1 | … | … `[OBSERVED]` |

### Behaviour

One row per rule. `B` rows are broken now; `U` rows must keep working.

| ID | When | Now (wrong) | After (expected) |
|---|---|---|---|
| `B-01` | … | … | … |

| ID | When | Must keep doing |
|---|---|---|
| `U-01` | … | … |

### Cause

A chain from symptom to root, at most 6 nodes, each naming `file` or function:

```mermaid
flowchart TD
    classDef changed fill:#fff3e0,stroke:#ef6c00,stroke-width:2px,color:#e65100

    seen["What you see"] --> mid["Why that happens"] --> root["Root cause<br/>(file) [Fix here]"]:::changed
```

State how you know (the probe and its output), and the other explanations you ruled out.

### Same cause elsewhere

| Place | Affected? | Action |
|---|---|---|
| … | yes · no · `[UNVERIFIED]` | fix now · leave (why) |

### Edge cases

Name the ones that apply and what happens in each: empty, very long, unusual characters · done twice or very fast · reload, reconnect, second tab or device · saved data from before the fix · other adapters or platforms · phone width and touch.

## Decisions

A decision is needed when the fix could sit in more than one place. Say what each option would also change: a fix in a shared part reaches every caller.

## Tasks and checks

1. **`T-01` is the failing test.** It must fail for the reported reason before any fix; log that output.
2. One change per task. No unrelated clean-up.
3. Every `B` and `U` row is covered by a test or a **You check** step.
4. After the fix, run the reproduce steps again and log what you see.

## When things go wrong

- **A fix does not work:** go back to the cause; do not stack a second fix on the first.
- **3 failed fixes:** stop and question the design with the user.
- **Cause not found:** say so in the review card. Call the plan a *mitigation*: list what was checked, the guard or logging you add, and how you will know if it happens again.
