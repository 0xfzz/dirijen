# Virtual Android

A host-local Android mirror plugin using `adb` + the scrcpy server protocol. It
keeps `adb`/`scrcpy-server` as external host tools (not bundled), starts a
session only when a device is opened, streams H.264 frames to a WebCodecs canvas,
forwards touch/scroll/keyboard/navigation controls, and captures device screens
for annotation.

## Requirements

- `adb` available on the host (or configured through `adbPath` / `DIRIJEN_VIRTUAL_ANDROID_ADB`;
  `ANDROID_HOME` / `ANDROID_SDK_ROOT` `platform-tools` are also searched via the injected
  `HostToolLocator`).
- `scrcpy-server` (`scrcpy-server.jar`) available from the `scrcpy` installation
  or configured through `scrcpyServerPath` / `DIRIJEN_VIRTUAL_ANDROID_SCRCPY_SERVER`;
  discovery uses OS-specific candidate tables (`src/host-tools.ts`).
- An authorized Android device/emulator (`adb devices -l` shows `device`).
- A browser with WebCodecs `VideoDecoder` support for live mirroring; screenshot
  capture and annotation still work through `adb exec-out screencap -p`.

All routes are mounted under `/api/plugins/virtual-android` behind normal Dirijen
authentication. The plugin supports scrcpy server protocol majors 3 and 4; pin a
version through the `scrcpyServerVersion` setting or env when needed.

## Surfaces & controls

Two surfaces share one mirror session and the same shared workbench shell:

- **`/android`** — full-page workbench (`StandalonePageTemplate layout="workbench"`)
  with `h1`/`main`/skip link and the same header/meta/stage anatomy as `/browser`.
- **Android inspector panel** — the same controls in the host inspector body
  without a duplicate page header.

Layout and controls:

- **Toolbar** — device selector with a usable minimum width + single primary
  action (`Start mirror`, `Restart mirror`, or `Switch device`), `Stop mirror`
  as the session lifecycle control, and `Refresh devices` / `Annotate` /
  `Reconnect` / `Open full page` direct on wide surfaces or in the **More**
  menu on narrow containers.
- **Meta bar** — `model · serial · Android version` and live `width×height`
  while mirroring; the panel includes the compact status badge here.
- **Stopped stage** — one repair/empty state for missing `adb`/`scrcpy`,
  no-device loading/retry, and a selectable `ListFrame` device list. Row clicks
  select a device; the toolbar CTA starts it (rows do not duplicate Start).
- **Running stage** — canvas in the shared `MediaStage`/`MediaFrame` pedestal
  with the instruction hint. Navigation keys live in a dedicated bottom
  **DeviceNavBar** (Back, Home, Recents, Power), separate from session stop and
  disabled while the annotation dialog is open.
- **Annotation** — captures a device screenshot into the shared annotation
  editor and attaches the annotated PNG to the composer with device metadata.
  Capture/upload/attach uses the shared `useAnnotatedScreenshot` flow and the
  annotation editor from `@dirijen/plugin-annotation` (its Tailwind utility classes
  are emitted by the host build's `@source` scan of that package).
- **Lifecycle difference:** Android is intentionally explicit-start and never
  launches `adb`/`scrcpy` just because the page or panel is opened. Select a
  ready device and press **Start mirror** (or **Restart/Switch** while running).
  Browser's full page auto-opens; Android does not. There is no `autoOpen` prop.
- **Keyboard & touch:** the mirror canvas forwards touch/click, wheel scroll,
  and audible hardware keys; use the shared toolbar/overflow controls on coarse
  pointers (targets expand to ≥44px via shared button primitives).

## Settings (Settings → Plugins → Virtual Android)

The manifest (`dirijen.plugin.json`) exposes these schema settings; env vars override or
complement paths:

| Setting | Default | Meaning |
|---|---|---|
| `adbPath` | `adb` | `adb` executable path; `DIRIJEN_VIRTUAL_ANDROID_ADB` also accepted. |
| `scrcpyServerPath` | _(autodetect)_ | `scrcpy-server.jar` path; `DIRIJEN_VIRTUAL_ANDROID_SCRCPY_SERVER` also accepted. |
| `scrcpyServerVersion` | _(detect)_ | Optional pin for the scrcpy server protocol handshake version. |
| `maxSize` | `720` | Longest video edge in pixels (`240–2560`). |
| `videoBitRate` | `4000000` | H.264 video bitrate in bps (`250000–50000000`). |
| `maxFps` | `30` | Frame-rate cap (`1–120`). |
| `idleMinutes` | `10` | Auto-stop mirror after inactivity (`0` = never) (`0–1440`). |
| `stayAwake` | `true` | Pass `stay_awake` while mirrored. |

Schema ranges/defaults are mirrored by `VIRTUAL_ANDROID_SETTINGS_SPEC` (`src/shared.ts`) and
parity-tested against `dirijen.plugin.json`.

## Build & verify

```bash
bun --cwd plugins/virtual-android typecheck
bun --cwd plugins/virtual-android build
bun --cwd plugins/virtual-android test
```

From the repo root, `bun run plugin:dev -- --root plugins/virtual-android --watch` rebuilds
on change and hot-reloads a running host. The annotation editor and reference UI come from
[`@dirijen/plugin-annotation`](../../packages/plugin-annotation/README.md); see the
[plugin index](../README.md) for sibling plugins.
