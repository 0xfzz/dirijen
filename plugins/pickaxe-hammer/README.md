# Pickaxe Hammer (`pickaxe-hammer`)

A Dirijen Web plugin that hammers **running** sessions with an animated Enchanted Diamond Pickaxe and fractures their surface — without ever shattering it — until the turn finishes.

## Behavior

Choose the hammer target in `/plugins`:

- **Session screen** (default): mounts on the host `transcript.above` slot inside each opened `SessionPane` (`pointer-events-none`, so scrolling, stopping turns, and typing remain usable). A large pickaxe strikes the open session and jagged fractures spread across the pane up to stage 9.
- **Sidebar session rows**: mounts a compact hammer into every running session row in the left sidebar, including sessions that are not open in a pane. The same stage 1..9 escalation is drawn with row-sized cracks and a small pickaxe, so each busy row looks like it is about to break.

Both modes swing on a configurable cadence (`swingIntervalMs`, default `650ms`) and stop swinging as soon as the session reaches a finished state (`done`, `idle`, `blocked`, `cancelled`, `errored`, or `exited`). Cracks then fade out smoothly. Host motion gating (`useMotionEnabled`, honoring both `prefers-reduced-motion` and `html[data-animations="off"]`) halts the swing loop.

## Settings

Configured from `/plugins` via `dirijen.plugin.json`:

- `enabled` (`boolean`, default `true`)
- `hammerTarget` (`'session' | 'sidebar'`, default `'session'`)
- `swingIntervalMs` (`350..1500`, default `650`)
- `pickaxeSizePx` (`96..320`, default `192`) — session-screen pickaxe
- `sidebarPickaxeSizePx` (`24..96`, default `48`) — sidebar-row pickaxe

Defaults and ranges come from `PICKAXE_SETTINGS_SPEC` (`src/shared.ts`), which is parity-tested
against `dirijen.plugin.json`. Slot payloads use the shared `@dirijen/web-sdk` transcript/sidebar
context decoders (never unchecked casts).

## Build & Verify

```bash
bun --cwd plugins/pickaxe-hammer build
bun --cwd plugins/pickaxe-hammer typecheck
bun test plugins/pickaxe-hammer/test/pickaxe-hammer.test.ts
```
