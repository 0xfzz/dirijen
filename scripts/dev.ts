/**
 * `bun run dev`: a development copy of the web app that leaves your real one alone.
 *
 * It rebuilds the client when its sources change and restarts the server when
 * server sources change, with its own port, state directory and web folder
 * under `.state/dev/`. Loopback only, no login.
 *
 * Extra flags go to the server, for example `bun run dev --port 9000`. Agents
 * still use your real home directory for their logins; for a fully separate
 * copy, run `HOME=/tmp/dirijen-dev-home bun run dev`.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEV = join(ROOT, '.state', 'dev');
const WEB_ROOT = join(DEV, 'public');
const PORT = '8789';

/** The server takes the first occurrence of a flag, so the caller's flags lead. */
const serverArgs = (extra: readonly string[]): string[] => [
  ...extra,
  '--host',
  '127.0.0.1',
  '--port',
  PORT,
  '--state-dir',
  join(DEV, 'state'),
  '--web-root',
  WEB_ROOT,
  '--no-auth',
];

/** Forwards the builder's output and resolves once the first build is done. */
async function firstBuild(stream: ReadableStream<Uint8Array>): Promise<void> {
  const ready = Promise.withResolvers<void>();
  void (async () => {
    const decoder = new TextDecoder();
    let seen = '';
    for await (const chunk of stream) {
      process.stdout.write(chunk);
      seen = (seen + decoder.decode(chunk, { stream: true })).slice(-200);
      if (seen.includes('watching')) ready.resolve();
    }
    ready.resolve();
  })();
  await ready.promise;
}

const builder = Bun.spawn(['bun', 'packages/web/build.mjs', '--watch', '--out', WEB_ROOT], {
  cwd: ROOT,
  stdout: 'pipe',
  stderr: 'inherit',
});
const children = [builder];
const stop = (): void => {
  for (const child of children) child.kill();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

await firstBuild(builder.stdout);
if (builder.exitCode !== null) process.exit(builder.exitCode);

const server = Bun.spawn(
  ['bun', '--watch', '--no-clear-screen', 'packages/web/server.ts', ...serverArgs(process.argv.slice(2))],
  { cwd: ROOT, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' },
);
children.push(server);

await Promise.race([builder.exited, server.exited]);
stop();
await Promise.all([builder.exited, server.exited]);
