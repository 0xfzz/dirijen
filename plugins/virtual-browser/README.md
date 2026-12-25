# Virtual Browser

A lightweight virtual browser inside Dirijen: a real headless Chromium runs
**on the Dirijen host** and its page is streamed into the UI, so you can see
and drive the host machine's `localhost` dev servers (Vite, Next, a plain
static server, …) even when you open Dirijen remotely — e.g. through
`https://dirijen.example.com`, where a direct `http://localhost` iframe would be
blocked as mixed content anyway.

Two surfaces share **one** browser session on the server:

- **`/browser`** — the full-page browser (open it from the sidebar footer
  menu, the command palette via “Open virtual browser”, `Ctrl+Shift+B`, or by
  visiting the URL). Uses the shared viewport-height workbench shell with a
  `main` landmark and skip link, and auto-starts Chromium on arrival.
- **Browser inspector panel** — the same browser in a compact panel beside
  the active chat. It never launches Chromium by itself; pressing **Open**
  does, and it keeps the same toolbar/meta/stage structure without a second
  page header.

## How it stays lightweight

- **Zero cost while stopped.** Chromium is spawned lazily on the first
  **Open** and killed on **Stop browser** (square stop control), on plugin
  disable/unload, and automatically after `idleMinutes` (default 10) without
  viewing or input.
- **No browser-automation dependency.** The plugin speaks the Chrome
  DevTools Protocol directly (one WebSocket) and finds a Chromium-family
  binary on the host — nothing extra is bundled or installed.
- **Change-only frames.** Chromium's screencast sends a JPEG only when the
  page paints; the client long-polls for the next frame, so an idle page
  costs ~one request per poll timeout.

## Chromium discovery

The server looks for an executable in this order:

1. The plugin setting **Executable path**, or the
   `DIRIJEN_VIRTUAL_BROWSER_EXECUTABLE` / `CHROME_PATH` env vars.
2. `chromium`, `chromium-browser`, `google-chrome`, `google-chrome-stable`,
   or `chrome` on `PATH` (Windows includes `PATHEXT` suffixes).
3. Playwright (`PLAYWRIGHT_BROWSERS_PATH`, `~/.cache/ms-playwright`, `%LOCALAPPDATA%/ms-playwright`)
   and Puppeteer (`~/.cache/puppeteer`) download caches, newest revision first.
4. OS-specific fixed app paths (Linux `/usr/bin/*`, macOS `/Applications/*`, Windows
   `Program Files/*`).

Discovery uses the shared `HostToolLocator` and data tables in `src/host-tools.ts`
(injected env/fs, no direct OS reads in plugin code), so the candidate lists are unit-tested
with fake Linux/macOS/Windows hosts. If none is found, opening the browser shows an error
explaining how to fix it (e.g. `bunx playwright install chromium`).

Multi-word address-bar input runs a configurable web search (`searchUrlTemplate`, default
DuckDuckGo, empty disables web search). The empty-stage quick picks include the configured
default page and the local host at `http://127.0.0.1:<hostPort>/` (`hostPort`, default `8788`
from platform `DEFAULT_WEB_PORT`).

## Controls

- **Toolbar layout** — history controls lead the session row, the address
  input keeps a usable minimum width and pairs with **Open** / **Go**, and
  secondary actions (`Annotate`, full-page switch, viewport presets) move into
  a **More** menu when the surface is narrow (for example a 389px inspector
  panel). **Stop browser** stays directly visible while running. Layout follows
  the workbench container width, not just the browser viewport.
- **Address bar** — bare hosts gain `http://` (`localhost:5173` works),
  multi-word text becomes a web search.
- **Viewport presets** — Desktop, Laptop, Tablet, and Mobile live in the
  toolbar on wide full-page surfaces and in the overflow menu on narrow ones.
- **Meta bar** — shows the page title and URL (or `No page loaded`), a loading
  spinner while navigating, and the live virtual viewport dimensions.
- **Pointer** — click, drag, hover, right-click, and wheel scrolling are
  forwarded at the virtual viewport's coordinates inside the shared framed
  stage.
- **Keyboard** — click the viewport to focus it, then type; keystrokes,
  Enter/Backspace/arrows/Tab/F-keys, and Ctrl/Alt/Meta chords go to the page.
- **Annotation** — while running, **Annotate** (toolbar on wide surfaces,
  More menu on narrow ones) captures a screenshot into the shared annotation
  editor and attaches the annotated PNG to the composer with page context.
  Capture/upload/attach uses the shared `useAnnotatedScreenshot` flow and the
  annotation editor from `@dirijen/plugin-annotation` (its Tailwind utility classes
  are emitted by the host build's `@source` scan of that package).
- The last visited URL and recent pages are remembered (plugin storage) and
  offered as quick one-click picks in the stopped-stage empty state; **Open**
  remains the single primary CTA in the toolbar.

## Settings (Settings → Plugins → Virtual Browser)

| Setting | Default | Meaning |
|---|---|---|
| Default page | `http://localhost:3000/` | Opened by the full page / Open button and included in quick picks. |
| Chromium executable path | _(autodetect)_ | Override binary discovery (see above). |
| Viewport width / height | `1280 × 800` | Virtual viewport for new sessions. |
| Idle stop (minutes) | `10` | Auto-stop Chromium after inactivity (`0` = never). An open viewer counts as activity. |
| Web search URL template | `https://duckduckgo.com/?q={query}` | Template for multi-word address-bar searches (`{query}` is URL-encoded); empty disables web search. |
| Host web port | `8788` | Port used for the local host quick pick (`127.0.0.1:<port>`); defaults from platform `DEFAULT_WEB_PORT`. |

Schema ranges/defaults are mirrored by `VIRTUAL_BROWSER_SETTINGS_SPEC` (`src/shared.ts`) and
parity-tested against `dirijen.plugin.json`.

## Security notes

- Routes live under `/api/plugins/virtual-browser/*`, i.e. behind the host's
  normal authentication — anyone who can open the browser can already drive
  the host's sessions.
- Only `http(s)` navigation is allowed; `file:`, `data:`, `javascript:` and
  credentialed URLs are refused, as are cloud metadata endpoints
  (`169.254.169.254`, `metadata.google.internal`, …). Loopback and private
  LAN targets — the point of the plugin — remain allowed.
- Every launch uses a fresh temporary profile (no persisted cookies or
  logins between stops) with a loopback-only DevTools port.

## Known limits

- One shared session/tab for all viewers (two people watching drive the
  same page). Tabs, downloads, file uploads, and clipboard sync are not
  implemented.
- The headless shell has no proprietary codecs (some video may not play);
  a full `google-chrome`/`chromium` binary avoids that.

## Development

```bash
bun run build        # dist/server.js, dist/client.js, dist/styles.css
bun run typecheck
bun test             # unit + live-Chromium integration (skips cleanly without one)
```

From the repo root, `bun run plugin:dev -- --root plugins/virtual-browser
--watch` rebuilds on change and hot-reloads a running host.
