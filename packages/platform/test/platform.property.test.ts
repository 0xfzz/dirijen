/**
 * Property-based & edge-case tests for `@dirijen/platform` using `fast-check`.
 *
 * Covers:
 * - `lines` UTF-8 decoding across arbitrary chunk & CRLF boundaries
 * - `createFs` atomic writes, exclusive locks, chmodIfExists, error cleanup, and line streams
 * - `createProcessInfo` lock claim/release invariants & `isAlive` bounds
 * - `spawnChild` process groups, stdio modes, write/end/kill/stop escalation, abort & exit codes
 * - `createCtx`, `which`, `sleep`, `createLogger`
 * - `createBunSqliteDriver`, `createDefaultSqlDriver`, `openSqlDatabase`
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import type { ByteStream } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { createLogger, lines, sleep, which } from '../src/ctx/env.ts';
import { createFs } from '../src/ctx/fs.ts';
import { spawnChild } from '../src/ctx/process.ts';
import { createProcessInfo } from '../src/ctx/process-info.ts';
import { createCtx } from '../src/ctx.ts';
import {
  createBunSqliteDriver,
  createDefaultSqlDriver,
  isProcessAlive,
  openSqlDatabase,
} from '../src/index.ts';
import { assertMode } from './host-paths.ts';
import { fcParams } from './setup-fc.ts';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-platform-fc-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function chunkBuffer(bytes: Uint8Array, sizes: readonly number[]): Uint8Array[] {
  const effective = sizes.some((s) => s > 0) ? sizes : [1];
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let i = 0;
  while (offset < bytes.length) {
    const step = effective[i % effective.length] ?? 1;
    i += 1;
    if (step === 0) continue;
    chunks.push(bytes.subarray(offset, offset + step));
    offset += step;
  }
  return chunks;
}

test('property: lines reconstructs arbitrary lines across CRLF, LF, CR and multi-byte chunk splits', async () => {
  const lineTextArb = fc.string({ unit: 'binary', maxLength: 24 }).filter((s) => !/[\r\n]/.test(s));
  const sepArb = fc.constantFrom('\n', '\r\n', '\r');

  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.tuple(lineTextArb, sepArb), { maxLength: 10 }),
      fc.option(
        lineTextArb.filter((s) => s.length > 0),
        { nil: undefined },
      ),
      fc.array(fc.integer({ min: 0, max: 7 }), { maxLength: 20 }),
      fc.boolean(),
      async (pairs, trailing, chunkSizes, asStrings) => {
        const raw = pairs.map(([text, sep]) => `${text}${sep}`).join('') + (trailing ?? '');
        const expected = (() => {
          if (raw.length === 0) return [];
          const split = raw.split(/\r\n|\r|\n/);
          if (raw.endsWith('\n') || raw.endsWith('\r')) split.pop();
          return split;
        })();

        const stream: ByteStream = asStrings
          ? (async function* () {
              // Emit empty string chunk first, then split by character count (safe for string path).
              yield '';
              let pos = 0;
              let idx = 0;
              const steps = chunkSizes.some((s) => s > 0) ? chunkSizes : [1];
              while (pos < raw.length) {
                const len = steps[idx % steps.length] ?? 1;
                idx += 1;
                if (len === 0) continue;
                yield raw.slice(pos, pos + len);
                pos += len;
              }
            })()
          : (async function* () {
              yield new Uint8Array(0);
              for (const chunk of chunkBuffer(new TextEncoder().encode(raw), chunkSizes)) {
                yield chunk;
              }
            })();

        const actual: string[] = [];
        for await (const line of lines(stream)) actual.push(line);
        assert.deepEqual(actual, expected);
      },
    ),
    fcParams,
  );

  // Specifically verify trailing incomplete UTF-8 bytes hit the final decoder.decode() tail branch.
  const incompleteUtf8: ByteStream = (async function* () {
    yield new Uint8Array([0xc3]); // truncated 2-byte UTF-8 sequence -> replacement char U+FFFD at EOF
  })();
  const tailLines: string[] = [];
  for await (const line of lines(incompleteUtf8)) tailLines.push(line);
  assert.deepEqual(tailLines, ['\uFFFD']);
});

test('property: createFs atomic writes, appends, locks, chmodIfExists, and error cleanup', async () => {
  await withTempDir(async (dir) => {
    const fs = createFs();
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.string({ maxLength: 40 }), { minLength: 1, maxLength: 5 }),
        async (writes) => {
          const target = join(dir, 'nested', 'state.txt');
          for (const content of writes) {
            await fs.write(target, content);
          }
          assert.equal(await fs.read(target), writes[writes.length - 1]);
          await assertMode(target, 0o600);
          assert.deepEqual(await readdir(join(dir, 'nested')), ['state.txt']);
        },
      ),
      { ...fcParams, numRuns: Math.min(fcParams.numRuns, 25) },
    );

    // mkdir on existing directory tightens mode; chmodIfExists works on existing & missing paths.
    const existingDir = join(dir, 'tighten');
    await fs.mkdir(existingDir);
    await fs.mkdir(existingDir);
    await assertMode(existingDir, 0o700);

    const permFile = join(existingDir, 'perm.txt');
    await fs.write(permFile, 'hi');
    await fs.chmodIfExists(permFile, 0o640);
    await assertMode(permFile, 0o640);
    await fs.chmodIfExists(join(existingDir, 'absent.txt'), 0o600);
    assert.equal(await fs.size(permFile), 2);
    assert.equal(await fs.exists(permFile), true);
    assert.deepEqual(await fs.list(existingDir), ['perm.txt']);

    // rename failure cleanup: attempting to write onto an existing directory fails & cleans up .tmp.
    const dirCollision = join(dir, 'collision-dir');
    await fs.mkdir(dirCollision);
    await assert.rejects(fs.write(dirCollision, 'cannot-overwrite-dir'));
    const leftovers = (await readdir(dir)).filter((name) => name.startsWith('collision-dir.'));
    assert.deepEqual(leftovers, []);

    // createExclusive non-EEXIST error propagates when parent path is a regular file.
    const blocker = join(dir, 'blocker');
    await writeFile(blocker, 'file');
    await assert.rejects(fs.createExclusive(join(blocker, 'lock'), 'pid'));
  });
});

test('property: createProcessInfo tracks lock ownership and validates PIDs', async () => {
  const info = createProcessInfo();
  assert.equal(info.pid, process.pid);
  assert.equal(info.platform, process.platform);
  assert.equal(info.isAlive(process.pid), true);
  assert.equal(info.isAlive(999_999_999), false);

  await fc.assert(
    fc.property(
      fc.oneof(
        fc.integer({ max: 0 }),
        fc.double({ noNaN: true }).filter((n) => !Number.isInteger(n)),
      ),
      (invalidPid) => {
        assert.equal(info.isAlive(invalidPid), false);
      },
    ),
    fcParams,
  );

  await fc.assert(
    fc.property(fc.array(fc.stringMatching(/^[a-z0-9_-]{1,12}$/), { maxLength: 20 }), (lockIds) => {
      const prefix = `${dirijenLockPrefix()}-`;
      const held = new Set<string>();
      for (const id of lockIds) {
        const key = `${prefix}${id}`;
        info.claimLock(key);
        held.add(key);
        assert.equal(info.holdsLock(key), true);
      }
      for (const key of held) {
        info.releaseLock(key);
        assert.equal(info.holdsLock(key), false);
      }
    }),
    fcParams,
  );
});

function dirijenLockPrefix(): string {
  return `fc-${process.pid}`;
}

test('createLogger writes formatted stderr when unquiet and respects onLog and quiet', () => {
  const seen: string[] = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    seen.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as typeof process.stderr.write;

  try {
    const logger = createLogger({});
    logger.debug('dbg');
    logger.info({ k: 1 });
    logger.warn('wrn');
    logger.error({ err: true });
    createLogger({ quiet: true }).error('ignored');
  } finally {
    process.stderr.write = origWrite;
  }

  assert.deepEqual(seen, [
    '[dirijen:debug] dbg\n',
    '[dirijen:info] {"k":1}\n',
    '[dirijen:warn] wrn\n',
    '[dirijen:error] {"err":true}\n',
  ]);
});

test('which searches PATH (skipping empty segments) and literal paths', async () => {
  const origPath = process.env['PATH'];
  try {
    process.env['PATH'] = `${delimiter}${delimiter}${origPath ?? ''}`;
    assert.ok(await which('node'));
    delete process.env['PATH'];
    assert.equal(await which('node'), null);
  } finally {
    process.env['PATH'] = origPath;
  }
});

test('createCtx wires all capabilities cleanly', async () => {
  await withTempDir(async (dir) => {
    const ctx = createCtx({ quiet: true, env: { DIRIJEN_TEST: 'ok' } });
    assert.ok(ctx.homeDir().length > 0);
    assert.ok(ctx.tmpDir().length > 0);
    assert.ok(ctx.randomId().length > 0);
    assert.deepEqual(ctx.env(), { DIRIJEN_TEST: 'ok' });
    assert.ok(ctx.clock.now() > 0);
    assert.ok(ctx.cwd().length > 0);
    await ctx.sleep(1);
    assert.equal(await ctx.which('definitely-not-a-command-xyz'), null);

    const defaultCtx = createCtx();
    assert.equal(typeof defaultCtx.env()['PATH'], 'string');
    assert.equal(typeof defaultCtx.fetch, 'function');

    const child = ctx.spawn(process.execPath, ['-e', 'process.stdout.write("hi\\n")'], { cwd: dir });
    const out: string[] = [];
    for await (const line of ctx.lines(child.stdout)) out.push(line);
    assert.deepEqual(out, ['hi']);
    assert.equal(await child.exited, 0);
  });
});

test('createCtx honors injected env for which and child spawn, and syncs PWD', async () => {
  await withTempDir(async (dir) => {
    const binDir = join(dir, 'bin');
    const binTool = join(binDir, 'fake-tool');
    await mkdir(binDir, { recursive: true });
    await writeFile(binTool, '');
    const ctx = createCtx({
      quiet: true,
      env: { PATH: binDir, INJECTED_ONLY: 'yes', PWD: '/stale' },
    });
    assert.equal(await ctx.which('fake-tool'), binTool);
    assert.equal(await ctx.which('definitely-missing-tool'), null);
    assert.equal(ctx.env()['PWD'], '/stale', 'spawn env sync must not mutate ctx.env()');

    const child = ctx.spawn(
      process.execPath,
      [
        '-e',
        'process.stdout.write(JSON.stringify({ pwd: process.env.PWD, only: process.env.INJECTED_ONLY, extra: process.env.EXTRA, home: process.env.HOME ?? null }))',
      ],
      { cwd: dir, env: { EXTRA: 'child' } },
    );
    const out: string[] = [];
    for await (const line of ctx.lines(child.stdout)) out.push(line);
    assert.equal(await child.exited, 0);
    assert.deepEqual(JSON.parse(out.join('')), {
      pwd: dir,
      only: 'yes',
      extra: 'child',
      home: null,
    });

    const noCwdChild = ctx.spawn(process.execPath, ['-e', 'process.stdout.write(process.env.PWD ?? "")'], {
      env: { PWD: '/explicit' },
    });
    const noCwdOut: string[] = [];
    for await (const line of ctx.lines(noCwdChild.stdout)) noCwdOut.push(line);
    assert.equal(await noCwdChild.exited, 0);
    assert.equal(noCwdOut.join(''), '/explicit');
  });
});

test('process liveness is unified between isProcessAlive and ctx.process.isAlive', () => {
  const info = createProcessInfo();
  for (const pid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, 999_999_999]) {
    assert.equal(info.isAlive(pid), isProcessAlive(pid), `disagreement for ${pid}`);
  }
  assert.equal(info.isAlive(process.pid), true);
});

test('spawnChild handles piped I/O, inherit mode, missing binaries, signals, and stop escalation', async () => {
  const warnLogs: unknown[] = [];
  const log = createLogger({
    onLog: (level, event) => {
      if (level === 'warn') warnLogs.push(event);
    },
  });

  // 1. Piped stdin/stdout/stderr round-trip via fast-check strings
  await fc.assert(
    fc.asyncProperty(fc.stringMatching(/^[a-z0-9 _-]{1,30}$/), async (payload) => {
      const child = spawnChild(
        process.execPath,
        ['-e', 'process.stdin.on("data",(d)=>{process.stdout.write(d);process.exit(0);})'],
        {},
        log,
      );
      assert.ok((child.pid ?? 0) > 0);
      assert.equal(child.write(payload), true);
      child.end();
      const chunks: string[] = [];
      for await (const line of lines(child.stdout)) chunks.push(line);
      assert.equal(chunks.join('\n'), payload);
      assert.equal(await child.exited, 0);
      // Post-exit write and end are safe no-ops.
      assert.equal(child.write('late'), false);
      child.end();
      await child.stop();
    }),
    { ...fcParams, numRuns: Math.min(fcParams.numRuns, 10) },
  );

  // 2. Non-existent binary triggers child 'error' handler -> exits -1.
  const badChild = spawnChild('definitely-missing-binary-dirijen-xyz', [], {}, log);
  assert.equal(await badChild.exited, -1);

  // 3. `stdio: 'inherit'` provides EMPTY_STREAM and returns false/no-op for write/end.
  const inheritChild = spawnChild(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'inherit' }, log);
  assert.equal(inheritChild.write('ignored'), false);
  inheritChild.end();
  const emptyOut: string[] = [];
  for await (const line of lines(inheritChild.stdout)) emptyOut.push(line);
  assert.deepEqual(emptyOut, []);
  assert.equal(await inheritChild.exited, 0);

  // 4. Child ignoring SIGTERM triggers SIGKILL escalation after killGraceMs and logs warning;
  //    calling stop() twice returns the identical promise.
  const stubborn = spawnChild(
    process.execPath,
    ['-e', 'process.on("SIGTERM", ()=>{}); setInterval(()=>{}, 1000);'],
    { killGraceMs: 25 },
    log,
  );
  // Allow event loop in child to install SIGTERM handler.
  await sleep(60);
  const s1 = stubborn.stop();
  const s2 = stubborn.stop();
  assert.equal(s1, s2);
  const stubbornCode = await s1;
  assert.equal(stubbornCode, -1);
  // Windows ends the process on SIGTERM, so there is nothing to escalate there.
  if (process.platform !== 'win32') assert.ok(warnLogs.length >= 1);

  // 5. Explicit kill() and AbortSignal (both live and pre-aborted).
  const liveAbort = new AbortController();
  const abortedLive = spawnChild(
    process.execPath,
    ['-e', 'setInterval(()=>{}, 1000);'],
    { signal: liveAbort.signal, killGraceMs: 20 },
    log,
  );
  liveAbort.abort();
  assert.equal(await abortedLive.exited, -1);

  const preAborted = spawnChild(
    process.execPath,
    ['-e', 'setInterval(()=>{}, 1000);'],
    { signal: AbortSignal.abort(), killGraceMs: 20 },
    log,
  );
  assert.equal(await preAborted.exited, -1);

  const killedDirect = spawnChild(process.execPath, ['-e', 'setInterval(()=>{}, 1000);'], {}, log);
  assert.equal(Reflect.apply(killedDirect.write, killedDirect, [undefined]), false);
  killedDirect.kill('SIGKILL');
  assert.equal(await killedDirect.exited, -1);

  // 6. Host process exit cleanup kills lingering !done child and removes listener afterward.
  let exitListener: (() => void) | null = null;
  let removedListener: (() => void) | null = null;
  const hostExit = {
    once: (_ev: 'exit', fn: () => void) => {
      exitListener = fn;
    },
    removeListener: (_ev: 'exit', fn: () => void) => {
      removedListener = fn;
    },
  };
  const orphan = spawnChild(process.execPath, ['-e', 'setInterval(()=>{}, 1000);'], {}, log, hostExit);
  assert.ok(exitListener !== null);
  (exitListener as () => void)();
  assert.equal(await orphan.exited, -1);
  await sleep(5);
  assert.equal(removedListener, exitListener);

  // 7. EPIPE / stdin error handler keeps parent alive when child closes fd 0 before write,
  //    and synchronous stdin.write exceptions return false cleanly.
  const epipeChild = spawnChild(
    'node',
    [
      '-e',
      'require("node:fs").closeSync(0); process.stdout.write("closed\\n"); setTimeout(()=>process.exit(0), 200);',
    ],
    {},
    log,
  );
  for await (const line of lines(epipeChild.stdout)) {
    if (line === 'closed') break;
  }
  epipeChild.write('x'.repeat(128 * 1024));
  await sleep(20);
  Reflect.apply(epipeChild.write, epipeChild, [undefined]);
  assert.equal(await epipeChild.exited, 0);
});

/** Open descriptors of this process under `dir`; only Linux lists them. */
async function openHandlesUnder(dir: string): Promise<number> {
  const links = await readdir('/proc/self/fd');
  const targets = await Promise.all(links.map((fd) => readlink(`/proc/self/fd/${fd}`).catch(() => '')));
  return targets.filter((target) => target.startsWith(dir)).length;
}

test('SQLite close releases the file even while a prepared statement is still referenced', async () => {
  await withTempDir(async (dir) => {
    const db = openSqlDatabase(join(dir, 'held.db'));
    db.exec('PRAGMA journal_mode = WAL; CREATE TABLE items (id INTEGER); INSERT INTO items VALUES (1)');
    const held = db.prepare('SELECT id FROM items');
    held.get();
    db.close();
    // Windows proves this by itself: removing `dir` fails with EBUSY while a handle is open.
    if (process.platform === 'linux') assert.equal(await openHandlesUnder(dir), 0);
    assert.throws(() => held.get());
  });
});

test('SQLite drivers cover bun:sqlite, readonly mode, and null->undefined misses', async () => {
  await withTempDir(async (dir) => {
    const dbPath = join(dir, 'test.db');
    const db = openSqlDatabase(dbPath);
    db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT NOT NULL)');
    const ins = db.prepare('INSERT INTO items (id, val) VALUES (?, ?)');
    ins.run(1, 'alpha');

    const sel = db.prepare('SELECT id, val FROM items WHERE id = ?');
    assert.deepEqual(sel.get(1), { id: 1, val: 'alpha' });
    assert.equal(sel.get(999), undefined);
    assert.deepEqual(db.prepare('SELECT id, val FROM items ORDER BY id').all(), [{ id: 1, val: 'alpha' }]);
    db.close();

    // Readonly open + explicit Bun driver check via fast-check rows
    const roDb = createBunSqliteDriver().open(dbPath, { readonly: true });
    assert.deepEqual(roDb.prepare('SELECT val FROM items WHERE id = ?').get(1), { val: 'alpha' });
    roDb.close();

    // Default driver singleton returns the same instance on repeated calls.
    assert.equal(createDefaultSqlDriver(), createDefaultSqlDriver());
  });
});
