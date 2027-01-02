![Dirijen](assets/dirijen-icon.svg)

# dirijen

> *dirijen* (Indonesian/Malay): **orchestra conductor**.

Dirijen lets one app talk to many coding-agent harnesses (Claude Code, Codex, OpenCode, Antigravity, Pi, Command Code, and your own) through a single interface: create sessions, send prompts, stream events, and read transcripts the same way for each. It comes with a web chat UI, a terminal client, and a plugin SDK.

## Quick start

Requirements: Bun 1.5 or later, and the coding-agent CLIs you want to use, installed and signed in.

```bash
bun install
cp .env.example .env     # set DIRIJEN_WEB_PASSWORD
bun run --cwd packages/web build
bun run --cwd packages/web start   # open http://127.0.0.1:8788
```

## Documentation

| To | Read |
|---|---|
| Understand how it fits together, and what each package does | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| Configure, secure, and deploy the web app | [`packages/web/README.md`](packages/web/README.md) |
| Use it from the terminal | [`packages/cli/README.md`](packages/cli/README.md) |
| Embed the engine in your own program | [`packages/runtime/README.md`](packages/runtime/README.md) |
| Add your own harness | [`packages/protocol/docs/customization/00-index.md`](packages/protocol/docs/customization/00-index.md) |
| Use or write plugins | [`plugins/README.md`](plugins/README.md), [`packages/web-sdk/README.md`](packages/web-sdk/README.md) |
| Run agents together | [`packages/coordination/README.md`](packages/coordination/README.md) |
| Develop this repository | [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md), [`FORMAL.md`](FORMAL.md) |

## Status

Prototype. APIs may change. [MIT license](LICENSE).
