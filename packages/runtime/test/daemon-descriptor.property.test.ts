import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { parseRuntimeDaemonDescriptor, RUNTIME_DAEMON_PROTOCOL_VERSION } from '../src/daemon/index.ts';
import { fcParams } from './setup-fc.ts';

test('property: parseRuntimeDaemonDescriptor accepts only valid loopback descriptors', async () => {
  await fc.assert(
    fc.property(
      fc.record({
        version: fc.constant(RUNTIME_DAEMON_PROTOCOL_VERSION),
        pid: fc.integer({ min: 1, max: 2_000_000 }),
        port: fc.integer({ min: 1, max: 65_535 }),
        host: fc.constantFrom('127.0.0.1', 'localhost', '[::1]'),
        stateDir: fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim() !== ''),
        startedAt: fc.integer({ min: 0, max: 2_000_000_000_000 }),
      }),
      ({ version, pid, port, host, stateDir, startedAt }) => {
        const parsed = parseRuntimeDaemonDescriptor({
          version,
          pid,
          endpoint: `http://${host}:${port}`,
          transport: 'http',
          stateDir,
          startedAt,
        });
        assert.ok(parsed !== null);
        assert.equal(parsed.pid, pid);
        assert.equal(parsed.stateDir, stateDir);
      },
    ),
    fcParams,
  );
});

test('property: non-loopback endpoints, bad versions, and arbitrary values are rejected without throwing', async () => {
  await fc.assert(
    fc.property(fc.anything(), (value) => {
      const result = parseRuntimeDaemonDescriptor(value);
      assert.ok(result === null || result.version === RUNTIME_DAEMON_PROTOCOL_VERSION);
    }),
    fcParams,
  );
  for (const bad of [
    {
      version: 1,
      pid: 10,
      endpoint: 'http://0.0.0.0:8080',
      transport: 'http',
      stateDir: '/tmp/a',
      startedAt: 1,
    },
    {
      version: 1,
      pid: 10,
      endpoint: 'https://127.0.0.1:8080',
      transport: 'http',
      stateDir: '/tmp/a',
      startedAt: 1,
    },
    {
      version: 1,
      pid: 10,
      endpoint: 'http://example.com:8080',
      transport: 'http',
      stateDir: '/tmp/a',
      startedAt: 1,
    },
    {
      version: 99,
      pid: 10,
      endpoint: 'http://127.0.0.1:8080',
      transport: 'http',
      stateDir: '/tmp/a',
      startedAt: 1,
    },
    {
      version: 1,
      pid: 0,
      endpoint: 'http://127.0.0.1:8080',
      transport: 'http',
      stateDir: '/tmp/a',
      startedAt: 1,
    },
  ]) {
    assert.equal(parseRuntimeDaemonDescriptor(bad), null);
  }
});
