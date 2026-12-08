# Pickaxe Hammer (`pickaxe-hammer`)

A minimal Dirijen Web plugin that hammers any opened **running** session (`starting` or `working`) with a big animated **Enchanted Diamond Pickaxe** and cracks the screen without breaking it until the turn finishes.

## Behavior

- Mounts on the host `transcript.above` UI slot inside each opened `SessionPane` (`pointer-events-none`, so scrolling, stopping turns, and typing remain completely usable).
- Swings the pickaxe on a configurable cadence (`swingIntervalMs`, default `650ms`), spreading jagged fracture lines across the pane up to stage 9 so it sits on the brink of breaking without shattering.
- Stops swinging and smoothly fades out the cracks when the session finishes (`done`, `idle`, `blocked`, `cancelled`, `errored`, or `exited`).

## Settings

Configured from `/plugins` via `dirijen.plugin.json`:

- `enabled` (`boolean`, default `true`)
- `swingIntervalMs` (`350..1500`, default `650`)
- `pickaxeSizePx` (`96..320`, default `192`)

## Build & Verify

```bash
bun --cwd plugins/pickaxe-hammer build
bun --cwd plugins/pickaxe-hammer typecheck
bun test plugins/pickaxe-hammer/test/pickaxe-hammer.test.ts
```
