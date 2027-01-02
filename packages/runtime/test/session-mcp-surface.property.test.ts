/**
 * Layer-4 fast-check invariants for the pure session MCP surface merge and
 * sanitization rules.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentAdapter, McpServerSpec } from '@dirijen/protocol';
import * as fc from 'fast-check';
import {
  HOST_MCP_SERVER_NAME,
  mergeSessionMcpServers,
  sanitizeHostMcpStatus,
} from '../src/sessions/session/mcp-surface.ts';
import { fcParams } from './setup-fc.ts';

function capabilities(mcp: boolean): AgentAdapter['capabilities'] {
  return { streaming: true, resume: true, mcp, images: false };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

const nameArb = fc.oneof(
  fc.constant(HOST_MCP_SERVER_NAME),
  fc.constantFrom('alpha', 'beta', 'gamma', 'delta'),
  fc.constantFrom('', '   '),
);

const secretArb = fc.stringMatching(/^[a-z0-9]{6,14}$/);

interface GeneratedSpec {
  readonly spec: McpServerSpec;
  readonly secrets: readonly string[];
}

const stdioSpecArb: fc.Arbitrary<GeneratedSpec> = fc
  .tuple(nameArb, fc.constantFrom('/opt/synthetic/bin/dirijen', '/usr/bin/node', 'node'), secretArb)
  .map(([name, command, secret]) => ({
    spec: {
      name,
      transport: 'stdio' as const,
      command,
      args: ['server.js', '--token', secret],
      env: [
        { name: 'DIRIJEN_MCP_TOKEN', value: secret },
        { name: 'OTHER_SECRET', value: `other_${secret}` },
      ],
    },
    secrets: [secret, `other_${secret}`],
  }));

const remoteSpecArb: fc.Arbitrary<GeneratedSpec> = fc
  .tuple(fc.constantFrom('http' as const, 'sse' as const), nameArb, secretArb)
  .map(([transport, name, secret]) => ({
    spec: {
      name,
      transport,
      url: `https://user:${secret}@mcp.example.com/sse?token=${secret}#section`,
      env: [{ name: 'REMOTE_TOKEN', value: `env_${secret}` }],
    },
    secrets: [secret, `env_${secret}`],
  }));

const generatedSpecArb: fc.Arbitrary<GeneratedSpec> = fc.oneof(stdioSpecArb, remoteSpecArb);

const specsArb = fc.array(generatedSpecArb, { maxLength: 3 });

test('property: session MCP merge is capability-gated, deduped, deterministic, idempotent, and non-mutating', async () => {
  await fc.assert(
    fc.property(fc.boolean(), specsArb, specsArb, (mcp, persistedGen, hostGen) => {
      const persisted = deepFreeze(persistedGen.map((entry) => entry.spec));
      const host = deepFreeze(hostGen.map((entry) => entry.spec));
      const persistedSnapshot = JSON.stringify(persisted);
      const hostSnapshot = JSON.stringify(host);
      const adapter = { capabilities: capabilities(mcp) };

      const result = mergeSessionMcpServers({ adapter, persisted, host });
      const validPersisted = persisted.filter((spec) => spec.name.trim() !== '');
      const validHost = host.filter((spec) => spec.name.trim() !== '');

      const outputNames = result.servers.map((spec) => spec.name);
      assert.ok(
        outputNames.every((name) => name.trim() !== ''),
        'output names are non-empty',
      );
      assert.equal(new Set(outputNames).size, outputNames.length, 'output server names are unique');

      // Independent oracle: last persisted entry wins per name, host overrides
      // same-name entries only when the adapter supports MCP; order follows
      // first occurrence in persisted then newly introduced host names.
      const expected = new Map<string, McpServerSpec>();
      for (const spec of validPersisted) expected.set(spec.name, spec);
      if (mcp) {
        for (const spec of validHost) expected.set(spec.name, spec);
      }
      assert.deepEqual(outputNames, [...expected.keys()]);
      for (const [name, expectedSpec] of expected) {
        assert.equal(
          result.servers.find((spec) => spec.name === name),
          expectedSpec,
          `spec for ${name} matches last-wins/host-override oracle`,
        );
      }

      assert.equal(result.hostSupported, mcp);
      assert.deepEqual(result.hostApplied, mcp ? validHost : []);
      assert.equal(result.omittedUnsupportedHost, !mcp && validHost.length > 0);

      const lastHostDirijen = [...validHost].reverse().find((spec) => spec.name === HOST_MCP_SERVER_NAME);
      if (mcp && lastHostDirijen !== undefined) {
        assert.equal(
          result.servers.find((spec) => spec.name === HOST_MCP_SERVER_NAME),
          lastHostDirijen,
          'reserved dirijen host spec deterministically wins over persisted',
        );
      }

      assert.equal(JSON.stringify(persisted), persistedSnapshot, 'persisted input arrays/specs unchanged');
      assert.equal(JSON.stringify(host), hostSnapshot, 'host input arrays/specs unchanged');

      const repeated = mergeSessionMcpServers({ adapter, persisted, host });
      assert.deepEqual(repeated, result, 'same inputs yield deterministic output');
      const idempotent = mergeSessionMcpServers({
        adapter,
        persisted: result.servers,
        host,
      });
      assert.deepEqual(idempotent.servers, result.servers, 'merge(merge(inputs)) is stable');

      const statuses = sanitizeHostMcpStatus(host);
      assert.equal(statuses.length, validHost.length);
      const allSecrets = hostGen.flatMap((entry) => entry.secrets);
      const statusJson = JSON.stringify(statuses);
      for (const secret of allSecrets) {
        assert.equal(statusJson.includes(secret), false, 'sanitized status never exposes generated secrets');
      }
      for (const entry of statuses) {
        assert.equal(entry.name.trim() === '', false);
        assert.equal(Object.hasOwn(entry, 'env'), false, 'status entries omit env');
        assert.equal(entry.source, 'session');
        assert.equal(entry.scope, 'host');
      }
    }),
    fcParams,
  );
});

test('property: sanitizeHostMcpStatus redacts generated URL credentials, query tokens, and env secrets', async () => {
  await fc.assert(
    fc.property(
      nameArb,
      secretArb,
      fc.constantFrom('http' as const, 'sse' as const),
      (name, secret, transport) => {
        const spec: McpServerSpec = {
          name,
          transport,
          url: `https://user:${secret}@mcp.example.com/path?token=${secret}#frag`,
          env: [{ name: 'SECRET_VALUE', value: `secret_${secret}` }],
        };
        const statuses = sanitizeHostMcpStatus([spec]);
        if (name.trim() === '') {
          assert.deepEqual(statuses, []);
          return;
        }
        assert.equal(statuses.length, 1);
        const entry = statuses[0];
        assert.equal(entry?.name, name);
        assert.equal(entry?.transport, transport);
        assert.equal(entry?.target, 'https://mcp.example.com');
        assert.equal(Object.hasOwn(entry ?? {}, 'env'), false);
        const serialized = JSON.stringify(entry);
        assert.equal(serialized.includes(secret), false);
        assert.equal(serialized.includes(`secret_${secret}`), false);
        assert.equal(serialized.includes('user'), false);
        assert.equal(serialized.includes('?token'), false);
        assert.equal(serialized.includes('#frag'), false);
      },
    ),
    fcParams,
  );
});
