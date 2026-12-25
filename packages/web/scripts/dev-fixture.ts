#!/usr/bin/env bun
/**
 * A dev server backed by the **fixture harness** instead of a real CLI.
 *
 * PLAN §9 asks for "one headless-browser pass over the real server — session flow,
 * held turn with Queue, and a fixture harness declaring every capability", and §7
 * makes that the v1 definition of done (FR-11). The production entrypoint
 * (`server.ts`) discovers whichever wrappers are installed, which need their host
 * CLIs to actually be installed and authenticated — fine for a user, useless for
 * a repeatable check.
 *
 * So this boots the *same* server, with the *same* wire, and swaps only the
 * harness. Core is real, persistence is real, SSE is real; the thing on the other
 * end of the pipe is `test/fixtures/agent.mjs`, which speaks the same NDJSON
 * convention a real CLI does.
 *
 *   bun scripts/dev-fixture.ts                 # http://127.0.0.1:<default fixture port>
 *   bun scripts/dev-fixture.ts --port 9000
 *   bun scripts/dev-fixture.ts --no-perm       # skip the blocking permission ask
 *   bun scripts/dev-fixture.ts --ask           # ask a turn-ending question
 *
 * This is a development and verification tool. It is not the product entrypoint
 * and it never claims to be: `server.ts` is what `dirijen-web` runs.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_DEV_FIXTURE_PORT } from '@dirijen/platform/config';
import { parseIntEnv } from '@dirijen/platform/env';
import { startServer } from '../server.ts';
import { WEB_ENV_KEYS } from '../src/server/state/server-env.ts';
import { demoSpec } from '../test/fixtures/spec.ts';

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value === undefined ? fallback : value;
}

async function main(): Promise<void> {
  const port =
    parseIntEnv(arg('port', String(DEFAULT_DEV_FIXTURE_PORT)), {
      key: '--port',
      min: 1,
      max: 65_535,
    }) ?? DEFAULT_DEV_FIXTURE_PORT;
  // A throwaway state dir unless one is named, so repeat runs start clean.
  const stateDir = process.argv.includes('--state-dir')
    ? arg('state-dir', '')
    : await mkdtemp(join(tmpdir(), 'dirijen-web-fixture-'));

  const spec = demoSpec({
    // Fast removes the artificial inter-chunk delay; the stream is still streamed.
    fast: true,
    // By default the fixture ASKS for permission mid-turn, which is what makes
    // the approval path (and therefore W4's cards) exercisable by hand.
    noPermission: flag('no-perm'),
    askQuestion: flag('ask'),
  });

  const password = process.argv.includes('--password')
    ? arg('password', '')
    : process.env[WEB_ENV_KEYS.password];

  const server = await startServer({
    port,
    stateDir,
    ...(password ? { password } : { noAuth: true }),
    // Replace discovered wrappers entirely: this server offers exactly one harness,
    // and it is the fixture. Nothing here is special-cased in the wire or core.
    wrappers: { adapters: [], adapterSpecs: [] },
    adapterSpecs: [spec],
  });

  process.stdout.write(
    [
      '',
      `  dirijen web · FIXTURE HARNESS · ${server.url}`,
      '  the adapter is test/fixtures/agent.mjs, not a real CLI',
      `  state ${stateDir}`,
      flag('no-perm')
        ? '  the fixture will NOT ask for permission'
        : '  the fixture WILL ask for permission mid-turn',
      '',
    ].join('\n'),
  );

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    process.stdout.write(`\n  ${signal} — closing sessions...\n`);
    void server.close().then(() => process.exit(0));
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

main().catch((error: unknown) => {
  process.stderr.write(`\n  ${error instanceof Error ? error.message : String(error)}\n\n`);
  process.exit(1);
});
