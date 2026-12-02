# AGENTS.md — Repository Engineering Guidelines

This file defines universal privacy, code-quality, dependency, and verification rules across the repository. For the package inventory and architecture overview, see [`README.md`](README.md).

---

## 1. Hygiene & Privacy (Strict)

- **Never commit local machine information.** Do not hardcode home directory paths (`/home/<user>`, `/Users/<user>`, `C:\Users\...`), OS usernames, personal emails, private workspace/project/tracker names, local hostnames or IPs, secrets, tokens, credentials, or local personal skill/plugin lists in source, docs, comments, tests, or fixtures.
- **Keep local runtime data gitignored.** Environment overrides, local state, caches, attachments, databases, and logs belong solely in gitignored paths (such as `.state/`, `.env`, `.env.*` excluding templates).
- **Use synthetic placeholders in tracked files.** Tests, docs, and captured fixtures must use neutral paths and identifiers (`/workspace`, `/tmp/...`, `/home/user/...`, `example.com`). Sanitize captured artifacts before committing.

---

## 2. Clean Code Principles

Write straightforward, maintainable code and follow these principles consistently:

- **DRY & Abstraction Principle:** Avoid duplicating logic or repeated expressions; implement each significant piece of behavior in one canonical place.
- **KISS, YAGNI & Simplest Thing That Works:** Solve concrete requirements as simply as possible. Avoid speculative flags, premature abstractions, or unused hooks.
- **Don't Make Me Think & Code for the Maintainer:** Prefer clear names, shallow nesting, early returns, explicit error handling, and concise comments explaining *why* (not *what*).
- **Principle of Least Astonishment:** Follow existing conventions and package contracts without hidden side effects.
- **Single Responsibility & Separation of Concerns:** Keep each module, function, and UI unit focused on one well-defined responsibility with clean boundaries between layers.
- **Open/Closed Principle:** Extend behavior through contracts, specs, tagged unions with exhaustive checks, and registries rather than editing shared code with hardcoded conditional branches.
- **Minimize Coupling, Maximize Cohesion & Law of Demeter:** Depend only on direct collaborators and public package entrypoints, pass dependencies explicitly, and co-locate related code.
- **Hide Implementation Details:** Keep internal helpers private and enforce module/package encapsulation across boundaries.
- **Avoid Premature Optimization:** Make behavior correct and readable first; optimize only concrete, measured bottlenecks.
- **Code Reuse & Embrace Change:** Reuse shared repository utilities and keep modules cleanly isolated so changes stay localized.

---

## 3. Built-in & Maintained Libraries First

Do **not** reinvent functionality from scratch when an existing standard or community library handles it cleanly:

- **Use Node built-ins first (`node:*`):** If a task can be solved with Node's standard library, use `node:*` modules directly instead of writing custom wrappers or adding extra dependencies, and keep zero-dependency packages strictly dependency-free.
- **Use established community libraries for complex capabilities:** Outside zero-dependency core modules, when a problem is too complex for Node built-ins alone, use a well-established, actively maintained, popular community library rather than building a bespoke implementation from scratch.

---

## 4. Verification

Run workspace formatting, lint, typecheck, and test checks before finishing changes:

```bash
npm run check
npm test
```

Follow any package-level `AGENTS.md` and `README.md` instructions when working inside a specific workspace package.
