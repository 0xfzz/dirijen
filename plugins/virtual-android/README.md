# Virtual Android

A host-local Android mirror plugin using `adb` + the scrcpy server protocol. It
keeps `adb`/`scrcpy-server` as external host tools (not bundled), starts a
session only when a device is opened, streams H.264 frames to a WebCodecs canvas,
forwards touch/scroll/keyboard/navigation controls, and captures device screens
for annotation.

## Requirements

- `adb` available on the host (or configured through `adbPath` / `DIRIJEN_VIRTUAL_ANDROID_ADB`).
- `scrcpy-server` (`scrcpy-server.jar`) available from the `scrcpy` installation
  or configured through `scrcpyServerPath` / `DIRIJEN_VIRTUAL_ANDROID_SCRCPY_SERVER`.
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
- **Lifecycle difference:** Android is intentionally explicit-start and never
  launches `adb`/`scrcpy` just because the page or panel is opened. Select a
  ready device and press **Start mirror** (or **Restart/Switch** while running).
  Browser's full page auto-opens; Android does not. There is no `autoOpen` prop.
- **Keyboard & touch:** the mirror canvas forwards touch/click, wheel scroll,
  and audible hardware keys; use the shared toolbar/overflow controls on coarse
  pointers (targets expand to ≥44px via shared button primitives).
