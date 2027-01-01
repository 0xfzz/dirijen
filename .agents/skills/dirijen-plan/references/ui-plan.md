# UI/UX improvement plans

For changes to how a screen looks, reads, or responds. The reviewer should be able to judge the result **without reading code**. Full worked example: [examples/ui-improvement.md](examples/ui-improvement.md).

## Investigate

1. **Pick one surface** (a panel, a row type, the composer). Several surfaces means several plans, or one `large` plan with a section each.
2. **Look at it running.** Desktop and phone width, light and dark. Screenshots are the best evidence; a claim read only from code is `[INFERRED]`.
3. **List its states** and reach each one you can.
4. **Note what to reuse:** tokens, `@dirijen/web-sdk/ui` primitives, surfaces and slots. A new primitive is a decision.
5. **Start from the user's complaint.** Quote it, then check for the same problem on sibling surfaces.

## "What changes" blocks

### Findings

| ID | What you see | Why it hurts | Severity | Evidence |
|---|---|---|---|---|
| `UI-01` | One concrete sentence | a heuristic or the user's words | P1 | `[OBSERVED]` screenshot |

Severity weighs how often it happens, how much it hurts, and whether people can get past it:

| Level | Meaning |
|---|---|
| **P0** | blocks the task, loses data, or cannot be reached |
| **P1** | often in the way; people work around it with effort |
| **P2** | noticeable, easy to live with |
| **P3** | cosmetic |

For "why it hurts", [the ten usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) give shared names, such as *consistency*, *visibility of status*, or *minimalist design*.

### Before / after screens

```text
BEFORE                               AFTER
┌──────────────────────────┐         ┌──────────────────────────┐
│ Title        [chip] [1]  │         │ Title                 ⌄  │
└──────────────────────────┘         └──────────────────────────┘
Extra line of numbers  [2]

[1] UI-01: the chip is removed      [2] UI-02: the line moves to details
```

- One pair per changed screen. Same width, at most 72 columns in total; stack them if wider.
- Mark each change `[1]`, `[2]` and name its finding underneath.
- Add a frame for every state that looks different, and a phone frame if the layout differs.
- Use made-up content. Include one long name or long text, where layouts usually break.

### States

| State | After the change |
|---|---|
| Default | … |
| Loading | … |
| Empty | … |
| Error | … |
| Long content | … |
| Phone width and touch | … |
| Keyboard and focus | … |
| Dark theme | … |

Write `same` or `not possible here` rather than leaving a row out; a missing row hides an unchecked case.

### Plugins

One or two lines: which surfaces and slots the change touches, and whether a plugin can still edit or replace them.

## Decisions

Layout and wording are taste, so **show** the options: a small wireframe per option under the `DEC-NN` diagram, one marked recommended.

## Checks

- **Automated:** tests for behaviour (`Given … When … Then …`), plus `bun run lint:ui` and the web tests.
- **You check:** numbered steps the reviewer can follow in the app, each ending in "you should see …". Cover light, dark, and phone width.
- After execution, take the same screenshots again and link each before/after pair in the log.
