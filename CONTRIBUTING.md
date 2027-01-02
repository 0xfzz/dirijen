# Contributing

## Develop

```bash
bun install      # also turns on the git hooks
bun run doctor   # what this machine is missing, and how to fix it
bun run dev      # development copy on http://127.0.0.1:8789
```

`bun run dev` keeps its state and built files under `.state/dev/`, so it leaves an app you already run alone. It rebuilds the client when client or UI kit sources change (reload the page), and restarts the server when server sources change. Plugins have their own watcher: `bun run plugin:dev` (see [`packages/web-sdk`](packages/web-sdk/README.md)). It has no login and listens on loopback only. Agents still use your real home directory for their logins; for a fully separate copy, run `HOME=/tmp/dirijen-dev-home bun run dev`.

| When | Run | Covers |
|---|---|---|
| While editing | `bun run test:changed` | tests affected by uncommitted changes |
| Before a push (the hook runs it) | `bun run check`, `bun run typecheck`, `bun run test:fast` | everything except the web tests |
| Before calling work done | `bun run verify` | check, typecheck, all tests |
| After changing code a formal model covers | `bun run formal:affected` | needs Node 26; see [`FORMAL.md`](FORMAL.md) |

Work on a branch, open a pull request, and merge once `ci-ok` is green. CI runs in stages: static checks, typecheck and a dependency audit (`bun run check:deps`) first, then the tests on Linux, macOS and Windows, with the formal models alongside; `ci-ok` summarizes them all. Every night it runs all formal models, the coverage floors, and the dependency audit. After raising a package's coverage, record it with `bun run test:coverage:strict <package> --write-baseline`.

Commits follow Conventional Commits, and user-facing changes need a changeset (`bun run changeset`; preview with `bun run version:status`). The rules are in [`AGENTS.md`](AGENTS.md).
