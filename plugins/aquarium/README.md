# Composer Aquarium (`aquarium`)

A lightweight Dirijen Web plugin that adds a miniature interactive aquarium to the `composer.backdrop` slot behind the active chat composer. It is off by default; turn on **Enable composer aquarium** in its plugin settings.

## Features

- **Four species with distinct movement & states:**
  - **Fish:** Swim fluidly with smooth steering, turning flips, and wagging tails.
  - **Crabs:** Scuttle along the sandy seabed floor with animated legs and reactive pincers.
  - **Jellyfish:** Glide via rhythmic bell contractions and trailing tentacles.
  - **Seahorses:** Drift gently upright along the reef flora with curled tails.
- **Lush swaying underwater flora:**
  - Kelp stalks with leaves, seagrass clusters, branching reef coral, sea fans, sea anemones, and seabed pebbles frame the seabed behind the creatures.
- **Persistent shared state across sessions:**
  - All sessions and panes share one continuous aquarium state (preserving creature positions, hunger levels, active pellets, and sea plants) with lightweight local storage snapshots across reloads.
- **Hunger & interactive feeding:**
  - Creatures move through `roaming`, `hungry`, `foraging`, `eating`, and `resting` states as hunger rises over time.
  - Click anywhere in the visible water behind or beside the composer to drop sinking food pellets; hungry creatures detect pellets, race toward them, eat, and settle back down.
  - Also exposes a **Feed aquarium** action in the composer `+` menu and command palette (`aquarium.feed`) for keyboard/mobile users.
- **Lightweight rendering:**
  - Single HTML5 `<canvas>` loop with DPR capped at `2`, default `30 FPS` frame budget, zero per-frame React re-renders, bounded entity/pellet pools, automatic pause when `document.hidden` or offscreen, and host motion gating (`useMotionEnabled`, honoring both `prefers-reduced-motion` and `html[data-animations="off"]`).

## Settings

The manifest schema ranges/defaults are mirrored by `AQUARIUM_SETTINGS_SPEC` in `src/shared.ts`
and parity-tested against `dirijen.plugin.json`; `resolveAquariumSettings` and snapshot
restoration consume the same resolved settings (including custom counts/rather than literal
defaults).

## Build & Verify

```bash
bun --cwd plugins/aquarium build
bun --cwd plugins/aquarium typecheck
bun test plugins/aquarium/test/aquarium.test.ts
```
