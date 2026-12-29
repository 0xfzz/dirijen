import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { createStaticFetch } from '../src/server/static.ts';

const runFile = promisify(execFile);

async function staticFixture(t: TestContext): Promise<{
  readonly dir: string;
  readonly serve: (
    pathname: string,
    method?: string,
    headers?: Record<string, string>,
  ) => Promise<Response | null>;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'web-static-containment-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const publicDir = join(dir, 'public');
  await mkdir(join(publicDir, 'docs'), { recursive: true });
  await writeFile(join(publicDir, 'asset.js'), 'export const asset = "inside";');
  await writeFile(join(publicDir, 'plain.js'), 'export const payload = "inside";');
  await writeFile(join(publicDir, 'docs', 'index.html'), '<p>inside</p>');
  await writeFile(join(dir, 'outside.js'), 'export const secret = "outside";');
  await writeFile(join(dir, 'outside.js.gz'), 'precompressed-outside');
  await mkdir(join(dir, 'outside-docs'));
  await writeFile(join(dir, 'outside-docs', 'index.html'), '<p>outside</p>');
  await symlink(join(publicDir, 'asset.js'), join(publicDir, 'alias.js'));
  await symlink(join(publicDir, 'docs'), join(publicDir, 'alias-docs'));
  await symlink(join(dir, 'outside.js'), join(publicDir, 'escape.js'));
  await symlink(join(dir, 'outside.js.gz'), join(publicDir, 'escape.js.gz'));
  await symlink(join(dir, 'outside.js.gz'), join(publicDir, 'plain.js.gz'));
  await symlink(join(dir, 'outside-docs'), join(publicDir, 'escape-docs'));
  await symlink(publicDir, join(dir, 'public-alias'));
  const serve = createStaticFetch(join(dir, 'public-alias'), { bun: null });
  return {
    dir,
    serve: (pathname, method = 'GET', headers) =>
      serve(
        new Request(`https://example.com${pathname}`, {
          method,
          ...(headers === undefined ? {} : { headers }),
        }),
        pathname,
      ),
  };
}

test('static file, directory, and compressed-sibling symlinks cannot escape the canonical root', async (t) => {
  const { serve } = await staticFixture(t);
  assert.equal(await serve('/escape.js'), null);
  assert.equal(await serve('/escape-docs/'), null);
  const compressed = await serve('/escape.js', 'GET', { 'accept-encoding': 'gzip' });
  if (compressed !== null) assert.doesNotMatch(await compressed.text(), /precompressed-outside/);
  assert.equal(compressed, null);
});

test('an external compressed sibling is ignored while the in-root asset is served', async (t) => {
  const { serve } = await staticFixture(t);
  const response = await serve('/plain.js', 'GET', { 'accept-encoding': 'gzip' });
  assert.notEqual(response, null);
  if (!response) return;
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.doesNotMatch(bytes.toString('utf8'), /precompressed-outside/);
  const body =
    response.headers.get('content-encoding') === 'gzip'
      ? gunzipSync(bytes).toString('utf8')
      : bytes.toString('utf8');
  assert.equal(body, 'export const payload = "inside";');
});

test('static containment preserves valid aliases and HEAD behavior', async (t) => {
  const { serve } = await staticFixture(t);
  const file = await serve('/alias.js');
  assert.match((await file?.text()) ?? '', /inside/);
  const directory = await serve('/alias-docs/');
  assert.match((await directory?.text()) ?? '', /inside/);
  const head = await serve('/asset.js', 'HEAD');
  assert.equal(head?.status, 200);
  assert.equal(await head?.text(), '');
  assert.equal(await serve('/missing.js'), null);
});

test('static cache lookup cannot retain a target after it is replaced by an external symlink', async (t) => {
  const { dir, serve } = await staticFixture(t);
  const cachedPath = join(dir, 'public', 'cached.js');
  const outsidePath = join(dir, 'replacement.js');
  await writeFile(cachedPath, 'safe');
  await writeFile(outsidePath, 'evil');
  const timestamp = new Date(1_700_000_000_000);
  await utimes(cachedPath, timestamp, timestamp);
  await utimes(outsidePath, timestamp, timestamp);
  const first = await serve('/cached.js');
  assert.equal(await first?.text(), 'safe');
  const etag = first?.headers.get('etag');
  await rm(cachedPath);
  await symlink(outsidePath, cachedPath);
  assert.equal(await serve('/cached.js'), null);
  assert.equal(
    await serve('/cached.js', 'GET', typeof etag === 'string' ? { 'if-none-match': etag } : {}),
    null,
  );
  assert.equal(await readFile(outsidePath, 'utf8'), 'evil');
});

test('static serving rejects non-regular files without opening a FIFO', async (t) => {
  if (process.platform === 'win32') {
    t.skip('FIFO fixtures need POSIX named pipes');
    return;
  }
  const { dir, serve } = await staticFixture(t);
  const fifo = join(dir, 'public', 'named-pipe.txt');
  await runFile('mkfifo', [fifo]);
  const pending = serve('/named-pipe.txt');
  const result = await Promise.race([pending, new Promise<'pending'>((resolve) => setTimeout(resolve, 100))]);
  if (result === 'pending') {
    await writeFile(fifo, 'unexpected', { flag: 'w' });
  }
  assert.equal(result, null);
});
