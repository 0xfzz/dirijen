/**
 * Crash and forced-shutdown behaviour with real processes: a web host running a
 * harness that forked a tree is SIGKILLed (or told twice to stop), and nothing
 * of that tree may be left running.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isProcessAlive, processStartId, sleep } from '@dirijen/platform';
import type { Block, Message, Session } from '@dirijen/protocol';

const HOST = fileURLToPath(new URL('./fixtures/crash-host.ts', import.meta.url));
/** Upper bound for any one condition; passing runs need a small fraction of it. */
const DEADLINE_MS = 30_000;
const TIMEOUT_MS = 90_000;

// Without a start id the host cannot prove a recorded pid is still its child, so it reaps nothing.
const skip =
  processStartId(process.pid) === undefined
    ? 'needs process start ids, which this platform does not provide'
    : false;
// Bun counts a skip without printing its reason.
if (skip) console.warn(`crash-recovery tests skipped: ${skip}`);

interface Report {
  session: Session;
  messages: Message[];
}

/** A process as this test saw it: the pid alone may be reused by a stranger. */
interface Seen {
  pid: number;
  startId: string;
}

const alive = ({ pid, startId }: Seen): boolean => isProcessAlive(pid, { startId });

async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), DEADLINE_MS);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + DEADLINE_MS;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

/** The recorded processes of the harness tree; only these are ever signalled by pid. */
async function seeTree(root: string): Promise<Seen[]> {
  const { pids } = JSON.parse(await readFile(join(root, 'pids.json'), 'utf8')) as { pids: number[] };
  return pids.flatMap((pid) => {
    const startId = processStartId(pid);
    return startId === undefined ? [] : [{ pid, startId }];
  });
}

/** A scratch root plus the hosts started in it, all torn down however the test ends. */
async function world(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-crash-'));
  await mkdir(join(root, 'home'));
  const hosts: ChildProcess[] = [];
  const tree: Seen[] = [];

  t.after(async () => {
    // Look while the hosts still run: a tree that never got reported is found here.
    const found = tree.length > 0 ? tree : await seeTree(root).catch(() => []);
    for (const host of hosts) host.kill('SIGKILL'); // a no-op once it has exited
    for (const seen of found) {
      if (processStartId(seen.pid) !== seen.startId) continue;
      try {
        process.kill(seen.pid, 'SIGKILL');
      } catch {
        // It ended between the check and the signal.
      }
    }
    await rm(root, { recursive: true, force: true });
  });

  const start = (mode: string, ...args: string[]) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('DIRIJEN_')),
    );
    const host = spawn(process.execPath, [HOST, mode, root, ...args], {
      cwd: root,
      env: { ...env, HOME: join(root, 'home'), USERPROFILE: join(root, 'home') },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    hosts.push(host);
    const exited = once(host, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
    const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
    const line = async (what: string): Promise<string> => {
      const next = await within(lines.next(), what);
      if (next.done) assert.fail(`the host ended before ${what}`);
      return next.value;
    };
    /** The report is the only JSON line; the host may print notices around it. */
    const report = async (): Promise<Report> => {
      for (;;) {
        const text = await line('the host report');
        if (text.startsWith('{')) return JSON.parse(text) as Report;
      }
    };
    return { host, exited, line, report };
  };

  /** Start a host and wait until its harness tree runs and its turn is logged. */
  const startTurn = async (mode: 'run' | 'hang-on-close') => {
    const started = start(mode);
    const before = await started.report();
    tree.push(...(await seeTree(root)));
    assert.equal(tree.length, 4, 'harness, two children and a grandchild are running');
    return { ...started, before };
  };

  return { root, tree, start, startTurn };
}

const ledgerFiles = (root: string): Promise<string[]> => readdir(join(root, 'state', 'processes'));

const blocksOf = (messages: readonly Message[]): Block[] => messages.flatMap((message) => message.blocks);

test('after kill -9 the next boot reaps the harness tree and keeps the transcript', {
  skip,
  timeout: TIMEOUT_MS,
}, async (t) => {
  const { root, tree, start, startTurn } = await world(t);
  const first = await startTurn('run');
  assert.equal((await ledgerFiles(root)).length, 1, 'the harness group is on record');

  first.host.kill('SIGKILL');
  await within(first.exited, 'the killed host to exit');
  assert.deepEqual(tree.filter(alive), tree, 'precondition: the tree outlives its host');

  const second = start('recover', first.before.session.id);
  const after = await second.report();
  assert.deepEqual(await within(second.exited, 'the second host to close'), [0, null]);
  await until(() => !tree.some(alive), 'the orphaned tree to die');
  assert.deepEqual(await ledgerFiles(root), [], 'no record is left behind');

  assert.equal(after.session.state, 'unknown', 'the interrupted turn is not reported as running');
  assert.deepEqual(
    after.messages.slice(0, first.before.messages.length).map((message) => [message.id, message.role]),
    first.before.messages.map((message) => [message.id, message.role]),
  );
  const logged = blocksOf(first.before.messages);
  const restored = blocksOf(after.messages);
  const texts = (blocks: Block[]) => blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []));
  assert.ok(texts(logged).includes('partial answer written before the crash'));
  assert.deepEqual(texts(restored), texts(logged), 'streamed text is neither lost nor repeated');
  const calls = (blocks: Block[]) => blocks.flatMap((block) => (block.type === 'tool_call' ? [block] : []));
  assert.deepEqual(
    calls(restored),
    calls(logged).map((call) => ({ ...call, status: 'declined' })),
    'the unfinished tool call is closed, not dropped',
  );
});

test('a second stop signal kills the harness tree and exits 130', {
  skip,
  timeout: TIMEOUT_MS,
}, async (t) => {
  const { tree, startTurn } = await world(t);
  const { host, exited, line } = await startTurn('hang-on-close');

  host.kill('SIGINT');
  while (!(await line('the shutdown notice')).includes('shutting down'));
  assert.deepEqual(tree.filter(alive), tree, 'one signal only asks the host to close');

  // Repeats inside the echo window are ignored, so ask until the host is gone.
  const again = setInterval(() => host.kill('SIGINT'), 50);
  try {
    assert.deepEqual(await within(exited, 'the forced exit'), [130, null]);
  } finally {
    clearInterval(again);
  }
  await until(() => !tree.some(alive), 'the harness tree to die');
});
