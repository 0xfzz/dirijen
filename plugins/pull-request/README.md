# Pull Request (`pull-request`)

Adds a **Pull request** button to the Changes panel that opens a GitHub pull request for the
session's branch with the [GitHub CLI](https://cli.github.com/), and shows that request's
checks.

## Requirements

- `git` and `gh` on the Dirijen host, with `gh auth login` done for the repository's host.
  The dialog says which of the two is missing.
- A session on a branch other than the default one, with a GitHub remote. The push remote is
  `branch.<name>.pushRemote`, `remote.pushDefault`, the branch's remote, then `origin`. For a
  fork, the request goes to the parent repository.
- The plugin needs `host:process`. Like any plugin outside the host bundle and `~/.dirijen`,
  it loads only after you approve it (see the [plugin index](../README.md)).

## What creating does

Nothing leaves the host until you press **Create pull request** on the confirmation step, which
shows the repository, base, head, title, description, and the commit to be pushed. The plugin
then:

1. re-reads the branch and refuses if the repository, head, or commit no longer match what you
   confirmed;
2. pushes exactly that commit (never forced; your git hooks run);
3. runs `gh pr create`.

Uncommitted changes are not included, and the confirmation warns when there are any.

The plugin registers no agent tool, hook, command, or timer, so agents and automations have no
path to it through Dirijen. An agent that can run shell commands on the host is a separate
matter: it is bound by its harness's permissions, not by this plugin.

## Safety notes

- `git` and `gh` run with argument arrays, never through a shell. Branch and remote names
  that start with `-` or are otherwise malformed are rejected, and `--end-of-options` precedes
  revisions and remotes.
- Titles are limited to 256 characters and descriptions to 16,000.
- Credentials embedded in remote URLs are stripped from error messages.
- SSH host aliases (`git@work-alias:owner/repo`) are not translated: `gh` is asked about the
  alias and reports that it is not signed in.

## Routes

All under `/api/plugins/pull-request`, behind the host's authentication.

| Route | Effect |
|---|---|
| `GET /sessions/:id/draft` | Describes the branch and suggests a title and description. |
| `GET /sessions/:id/checks` | The branch's pull request and its checks. |
| `POST /sessions/:id/pull-requests` | Pushes and creates; JSON body with the confirmed values. |

## Build and verify

```bash
bun run --cwd plugins/pull-request typecheck
bun run --cwd plugins/pull-request build
bun run --cwd plugins/pull-request test
```

Tests use a temporary repository with a local bare remote and a fake `gh`; they never contact
GitHub.
