# 05 — Remote Deployment (latency-first)

Dirijen is assumed to be reached remotely (150–300 ms RTT, low bandwidth).
Network physics dominates perceived latency there, so the deployment
contract is part of the product, not an ops afterthought. The budgets this
config must satisfy live in the plan's §4.6 and are exercised by
`bun run bench:remote`.

## Origin (this server)

- **Precompressed static assets.** The production build writes `.br`/`.gz`
  siblings for the shell and lazy chunks; `static.ts` streams them
  zero-copy with per-variant ETags. There is no runtime compression cache
  on that path.
- **Immutable caching.** `/chunks/` is content-addressed or build-scoped and served with `Cache-Control: public, max-age=31536000, immutable`.
  served `public, max-age=31536000, immutable`. The shell (`/`, `app.js`,
  `globals.css`) and `/icons/` (stable URLs) are `no-cache` + ETag
  revalidation, and every shell URL in `index.html` carries a
  `?v=<content-hash>` key.
- **No redirect chains, no CORS preflight.** Assets are same-origin and the
  canonical URL is the server root; do not add proxy redirects in front.
- **API is never cached.** `/api/*` must stay uncached at every layer.
- **Single-request boot.** `GET /api/bootstrap` returns `info + sessions +
  workspaces + panes` in one response (one sequential RTT); the client
  falls back to the individual endpoints only if bootstrap fails.

## Reverse proxy / CDN (required when exposing remotely)

Front the origin with a proxy or CDN that provides:

- **HTTP/2 or HTTP/3 with TLS 1.3** (prefer 0-RTT session resumption where
  the client supports it). Do not enable HTTP/2 server push — browsers
  removed it; the shell uses `<link rel="preload">` instead.
- **Brotli/gzip passthrough** is already handled by the origin for
  precompressed assets; a CDN may additionally cache `/chunks/*`,
  `/chunks/*`, `/icons/*` as immutable. Never cache `/`, `app.js`,
  `globals.css` (beyond normal revalidation), or anything under `/api/`.
- **SSE must not be buffered.** For `/api/events` disable response
  buffering and compression transforms, e.g. nginx:
  `proxy_buffering off; proxy_cache off;` plus response headers
  `X-Accel-Buffering: no` and `Cache-Control: no-transform`. Keep the
  connection long-lived (no short idle/read timeouts below the SSE
  heartbeat cadence) so reconnects resume with `?since=`/`Last-Event-ID`
  instead of full snapshots.
- **HSTS** on the public hostname.
- **103 Early Hints** (optional): where the proxy supports it, emit early
  hints for the hashed `app.js`/`globals.css` URLs from the current
  `index.html` so asset discovery overlaps the HTML round trip. The
  `<link rel="preload">` tags in `index.html` cover browsers without
  Early Hints support.

## Client behavior this enables

- Cold boot: HTML → preloads (one parallel level) → one bootstrap RTT.
- Warm reload: the service worker serves the cached shell immediately
  (stale-while-revalidate) — network-independent paint on slow links.
- Loaded interactions never wait on the network: sessions/workspaces/panes
  render from local state + the bounded local-first cache
  (`src/client/lib/offline-cache.ts`), then revalidate in the background.
- Every JSON/upload request carries a deadline (30 s / 120 s defaults,
  `TIMEOUT` wire error) so a stalled link can never spin a spinner forever.
