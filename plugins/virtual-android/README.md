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
