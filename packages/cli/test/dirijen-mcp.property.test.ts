/**
 * Layer-4 fast-check invariants for the unified MCP server: JSON-RPC framing,
 * id echo/notifications/parse errors, strict skill URI containment, env
 * fail-closed gating, catalog schema serialization/no actor overrides, and
 * bounded UTF-8 output truncation.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSkillResourceUri, skillResourceUri } from '@dirijen/runtime';
import * as fc from 'fast-check';
import {
  boundOutputText,
  buildInputSchema,
  catalogDeclaresForbiddenKey,
  createDirijenMcpServer,
  evaluateMcpEnv,
  FORBIDDEN_OVERRIDE_KEYS,
  formatTextToolResult,
  jsonRpcResult,
  MCP_TOOL_SPECS,
  parseJsonRpcLine,
  requestIdKey,
  serializeRpcMessage,
  validateToolArguments,
} from '../src/mcp/index.ts';
import { fcParams } from './setup-fc.ts';

const idArb = fc.oneof(fc.string(), fc.integer(), fc.constant(null));
const methodArb = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9_/.-]{0,30}$/);

test('JSON-RPC parse preserves ids/methods and encodes one response per line', async () => {
  await fc.assert(
    fc.property(
      idArb,
      methodArb,
      fc.dictionary(fc.string(), fc.string(), { maxKeys: 4 }),
      (id, method, params) => {
        const raw = JSON.stringify({ jsonrpc: '2.0', id, method, params });
        const parsed = parseJsonRpcLine(raw);
        assert.equal(parsed.kind, 'request');
        if (parsed.kind !== 'request') return;
        assert.equal(parsed.request.id, id);
        assert.equal(parsed.request.method, method);
        assert.deepEqual(parsed.request.params, JSON.parse(JSON.stringify(params)));
        const response = jsonRpcResult(id, { text: 'line\nbreak', method });
        const line = serializeRpcMessage(response);
        assert.equal(line.includes('\n'), false, 'serialized response must remain newline-free');
        const roundTrip = JSON.parse(line) as { id: unknown; result: { text: string } };
        assert.equal(roundTrip.id, id);
        assert.equal(roundTrip.result.text, 'line\nbreak');
      },
    ),
    fcParams,
  );
});

test('notifications (including missing ids and legacy array frames) never produce a response', async () => {
  await fc.assert(
    fc.asyncProperty(
      methodArb,
      fc.dictionary(fc.string(), fc.string(), { maxKeys: 3 }),
      async (method, params) => {
        const raw = JSON.stringify({ jsonrpc: '2.0', method: `notifications/${method}`, params });
        const parsed = parseJsonRpcLine(raw);
        assert.equal(parsed.kind, 'notification');
        const server = createDirijenMcpServer({ env: {} });
        const response = await server.handleMessage(raw);
        assert.equal(response, null);
      },
    ),
    { ...fcParams, numRuns: 50 },
  );
  const arrayParsed = parseJsonRpcLine('[]');
  assert.equal(arrayParsed.kind, 'notification');
});

test('invalid JSON and non-object JSON values map to -32700 with null id', async () => {
  const nonObjectJsonArb = fc.oneof(
    fc.constant('null'),
    fc.constant('1'),
    fc.constant('"text"'),
    fc.constant('true'),
  );
  await fc.assert(
    fc.property(
      fc.oneof(
        nonObjectJsonArb,
        fc.string().map((value) => `{bad:${value}`),
      ),
      (raw) => {
        const parsed = parseJsonRpcLine(raw);
        assert.equal(parsed.kind, 'parse_error');
        if (parsed.kind !== 'parse_error') return;
        const error = parsed.response['error'] as { code: number };
        assert.equal(error.code, -32700);
        assert.equal(parsed.response['id'], null);
      },
    ),
    fcParams,
  );
});

test('unknown methods return -32601 and null/string/integer ids echo exactly', async () => {
  await fc.assert(
    fc.asyncProperty(idArb, methodArb, async (id, method) => {
      const server = createDirijenMcpServer({ env: {} });
      const pingId = await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }));
      assert.ok(pingId);
      assert.equal(pingId['id'], id);
      const unknown = await server.handleMessage(
        JSON.stringify({ jsonrpc: '2.0', id, method: `unknown_${method}` }),
      );
      assert.ok(unknown);
      assert.equal(unknown['id'], id);
      assert.equal((unknown['error'] as { code: number }).code, -32601);
    }),
    { ...fcParams, numRuns: 60 },
  );
});

test('request id map keys distinguish string, number, and null ids', () => {
  const keys = new Set([requestIdKey('1'), requestIdKey(1), requestIdKey(null), requestIdKey('null')]);
  assert.equal(keys.size, 4);
});

test('skill URI parser rejects traversal/encoding/query/hash and round-trips valid paths', async () => {
  const malicious = fc.oneof(
    fc.constant('skill://dirijen/dirijen-agent/../dirijen-recall/SKILL.md'),
    fc.constant('skill://dirijen/dirijen-agent/references/../../etc/passwd'),
    fc.constant('skill://dirijen/dirijen-agent/%2e%2e/SKILL.md'),
    fc.constant('skill://dirijen/dirijen-agent/SKILL.md?x=1'),
    fc.constant('skill://dirijen/dirijen-agent/SKILL.md#frag'),
    fc.constant('skill://dirijen/dirijen-agent\\SKILL.md'),
    fc.constant('skill://other/dirijen-agent/SKILL.md'),
    fc.constant('skill://dirijen/unknown-skill/SKILL.md'),
    fc.constant('skill://dirijen/dirijen-agent/references/x.txt'),
    fc.constant('skill://dirijen/dirijen-agent/scripts/run.sh'),
    fc.constant('/etc/passwd'),
    fc.constant('SKILL.md'),
  );
  await fc.assert(
    fc.property(malicious, (uri) => {
      assert.equal(parseSkillResourceUri(uri), null, uri);
    }),
    fcParams,
  );
  await fc.assert(
    fc.property(
      fc.constantFrom('dirijen-agent', 'dirijen-recall', 'dirijen-recipe-security-audit'),
      fc.constantFrom('SKILL.md', 'references/recovery.md', 'references/a-b_c.md'),
      (name, path) => {
        const uri = skillResourceUri(name, path);
        assert.deepEqual(parseSkillResourceUri(uri), { name, path });
      },
    ),
    fcParams,
  );
});

test('env gate fails closed iff session id or state dir is missing/blank', async () => {
  const envValueArb = fc.oneof(
    fc.constant(undefined),
    fc.constant(''),
    fc.constant('   '),
    fc.string({ minLength: 1, maxLength: 20 }).map((value) => `  ${value}  `),
  );
  await fc.assert(
    fc.property(envValueArb, envValueArb, (sessionId, stateDir) => {
      const gate = evaluateMcpEnv({
        DIRIJEN_SESSION_ID: sessionId,
        DIRIJEN_STATE_DIR: stateDir,
      });
      const sessionOk = sessionId !== undefined && sessionId.trim() !== '';
      const stateOk = stateDir !== undefined && stateDir.trim() !== '';
      assert.equal(gate.ok, sessionOk && stateOk);
      if (gate.ok) {
        assert.equal(gate.config.sessionId, sessionId?.trim());
        assert.equal(gate.config.stateDir, stateDir?.trim());
      } else {
        assert.equal(gate.code, 'SESSION_ENV_MISSING');
        assert.equal(gate.missing.includes('DIRIJEN_SESSION_ID'), !sessionOk);
        assert.equal(gate.missing.includes('DIRIJEN_STATE_DIR'), !stateOk);
      }
      const server = createDirijenMcpServer({
        env: {
          DIRIJEN_SESSION_ID: sessionId,
          DIRIJEN_STATE_DIR: stateDir,
        },
      });
      assert.equal(server.toolNames.length === 0, !gate.ok);
    }),
    { ...fcParams, numRuns: 120 },
  );
});

test('every catalog schema is JSON-serializable and rejects actor override keys', async () => {
  assert.equal(catalogDeclaresForbiddenKey(), undefined);
  for (const tool of MCP_TOOL_SPECS) {
    const schema = buildInputSchema(tool);
    const first = JSON.stringify(schema);
    const second = JSON.stringify(buildInputSchema(tool));
    assert.equal(first, second);
    const parsed = JSON.parse(first) as { type: string; properties: Record<string, unknown> };
    assert.equal(parsed.type, 'object');
    for (const key of FORBIDDEN_OVERRIDE_KEYS) {
      assert.equal(Object.hasOwn(parsed.properties, key), false);
    }
  }
  await fc.assert(
    fc.property(
      fc.constantFrom(...MCP_TOOL_SPECS.map((tool) => tool.name)),
      fc.constantFrom(...FORBIDDEN_OVERRIDE_KEYS),
      fc.string(),
      (toolName, key, value) => {
        const result = validateToolArguments(toolName, { [key]: value });
        assert.equal(result.ok, false);
        if (!result.ok) assert.equal(result.code, 'FORBIDDEN_OVERRIDE');
      },
    ),
    fcParams,
  );
  await fc.assert(
    fc.property(
      fc.constantFrom(...MCP_TOOL_SPECS.map((tool) => tool.name)),
      fc.dictionary(
        fc.constantFrom('body', 'to', 'key', 'value', 'action', 'unknown', 'timeoutMs', 'cwd'),
        fc.oneof(
          fc.string(),
          fc.integer(),
          fc.boolean(),
          fc.constant(null),
          fc.array(fc.string(), { maxLength: 2 }),
          fc.dictionary(fc.string(), fc.string(), { maxKeys: 2 }),
        ),
        { maxKeys: 5 },
      ),
      (toolName, args) => {
        const result = validateToolArguments(toolName, args);
        assert.equal(typeof result.ok, 'boolean');
        assert.doesNotThrow(() => JSON.stringify(result));
      },
    ),
    fcParams,
  );
});

test('boundOutputText guarantees UTF-8 byte ceilings and truncation notice', async () => {
  const unicodeArb = fc
    .array(fc.integer({ min: 0x20, max: 0x10ffff }), { maxLength: 40 })
    .map((codes) => codes.map((code) => String.fromCodePoint(code)).join(''));
  const textArb = fc.oneof(fc.string(), fc.string({ unit: 'binary' }), unicodeArb);
  const limitArb = fc.integer({ min: 16, max: 1024 });
  await fc.assert(
    fc.property(textArb, limitArb, (text, maxBytes) => {
      const bounded = boundOutputText(text, maxBytes);
      const bytes = new TextEncoder().encode(bounded).length;
      assert.ok(bytes <= maxBytes, `bounded ${bytes} > ${maxBytes}`);
      const originalBytes = new TextEncoder().encode(text).length;
      if (originalBytes <= maxBytes) {
        assert.equal(bounded, text);
      } else {
        assert.match(bounded, /truncat/);
      }
      const result = formatTextToolResult(text, false, maxBytes);
      const content = result['content'] as Array<{ text: string }>;
      assert.ok(new TextEncoder().encode(content[0]?.text ?? '').length <= maxBytes);
    }),
    fcParams,
  );
});
