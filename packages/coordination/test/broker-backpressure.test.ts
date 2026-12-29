import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  coordDbPath,
  createCoordServer,
  createCoordService,
  ensureCoordinatorParticipant,
  MethodRegistry,
} from '../src/index.ts';

async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('R20A broker rejects overflow while preserving every admitted request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'coord-broker-backpressure-'));
  const service = createCoordService({ path: coordDbPath(dir) });
  const root = ensureCoordinatorParticipant(service, { cwd: '/workspace' });
  const lease = await service.authority.issue({
    subjectId: root.id,
    kind: 'coordinator',
    rootId: root.id,
    parentId: null,
    depth: 0,
  });
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const methods = new MethodRegistry({ includeDefaults: false });
  methods.registerMethod('test.hold', {
    scope: null,
    async handle(params) {
      started.push(String(params['value']));
      await gate;
      return { value: params['value'] };
    },
  });
  const server = await createCoordServer({
    service,
    endpoint: join(dir, 'coord.sock'),
    transport: 'unix',
    methods,
    maxConcurrentPerSocket: 1,
    maxPendingPerSocket: 1,
  });
  const socket = createConnection(server.endpoint);
  try {
    const responses: Array<Record<string, unknown>> = [];
    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline < 0) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line !== '') responses.push(JSON.parse(line) as Record<string, unknown>);
      }
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    for (const id of ['first', 'second', 'overflow']) {
      socket.write(
        `${JSON.stringify({ id, auth: lease.token, method: 'test.hold', params: { value: id } })}\n`,
      );
    }

    await until(() => responses.length >= 1, 'the overflow response arrives');
    const overflow = responses.find((response) => response['id'] === 'overflow');
    assert.ok(overflow);
    assert.equal(overflow['kind'], 'err');
    assert.equal(overflow['code'], 'CAP_EXCEEDED');
    assert.match(String(overflow['message']), /1 pending frames/);
    assert.deepEqual(started, ['first']);

    release();
    await until(
      () => responses.some((response) => response['id'] === 'second'),
      'both admitted calls finish',
    );
    assert.equal(started.includes('second'), true);
    assert.equal(started.includes('overflow'), false);
    for (const id of ['first', 'second']) {
      const response = responses.find((candidate) => candidate['id'] === id);
      assert.equal(response?.['kind'], 'ok');
    }
  } finally {
    release();
    socket.destroy();
    await server.close();
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});
