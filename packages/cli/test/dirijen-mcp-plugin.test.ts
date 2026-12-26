/**
 * T-08 plugin meta-tools over the host bridge: self-discovery guide list/detail,
 * execute forwarding, schema/recursion guards, sanitized errors, and
 * PLUGINS_UNAVAILABLE when no bridge is configured.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import {
  type BridgeFetch,
  type BridgeFetchInit,
  type BridgeFetchResponse,
  createDirijenMcpServer,
} from '../src/mcp/index.ts';
import {
  extractActivePluginsFromGuideResult,
  formatPluginExecuteDescription,
  formatPluginGuideDescription,
  MAX_EXECUTE_APPENDED_CHARS,
  MAX_GUIDE_APPENDED_CHARS,
} from '../src/mcp/plugin-description.ts';

interface PluginRequest {
  readonly body: Record<string, unknown>;
  readonly init: BridgeFetchInit;
}

function response(payload: unknown, status = 200): BridgeFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    text: async () => JSON.stringify(payload),
  };
}

function parseTool(raw: Record<string, unknown>): {
  readonly isError: boolean;
  readonly text: string;
  readonly json: Record<string, unknown>;
} {
  const result = raw['result'] as { content: Array<{ text: string }>; isError?: boolean };
  const text = result.content[0]?.text ?? '';
  const parsed = JSON.parse(text) as unknown;
  assert.equal(typeof parsed, 'object');
  assert.notEqual(parsed, null);
  return { isError: result.isError === true, text, json: parsed as Record<string, unknown> };
}

async function call(
  server: ReturnType<typeof createDirijenMcpServer>,
  id: number,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const raw = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  );
  assert.ok(raw);
  return raw;
}

const BRIDGE_ENV = {
  DIRIJEN_SESSION_ID: 'ses_1',
  DIRIJEN_STATE_DIR: '/tmp/state',
  DIRIJEN_MCP_BRIDGE_URL: 'http://127.0.0.1:43123',
  DIRIJEN_MCP_TOKEN: 'synthetic-test-token',
};

test('plugin tools self-discover and execute a synthetic camera plugin', async () => {
  const requests: PluginRequest[] = [];
  const fetch: BridgeFetch = async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:43123/v1/plugin');
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    requests.push({ body, init });
    if (body['action'] === 'guide' && body['plugin'] === undefined) {
      return response({
        ok: true,
        result: {
          plugins: [
            {
              id: 'example-home-camera',
              displayName: 'Example Home Camera',
              description: 'Control a synthetic home camera.',
              tools: ['status', 'pause', 'resume'],
              stateScopes: ['global', 'session'],
            },
          ],
        },
      });
    }
    if (body['action'] === 'guide' && body['plugin'] === 'example-home-camera') {
      return response({
        ok: true,
        result: {
          plugin: 'example-home-camera',
          guide: '# Example Home Camera\nUse status/pause/resume.',
          tools: [
            {
              name: 'pause',
              description: 'Pause recording for N minutes.',
              inputSchema: { type: 'object', properties: { minutes: { type: 'integer' } } },
            },
          ],
        },
      });
    }
    if (body['action'] === 'execute' && body['tool'] === 'pause') {
      const args = body['args'] as { minutes?: number };
      return response({
        ok: true,
        result: { ok: true, state: 'paused', pausedMinutes: args.minutes ?? null },
      });
    }
    if (body['action'] === 'execute' && String(body['tool']).endsWith('.status')) {
      return response({ ok: true, result: { ok: true, state: 'active' } });
    }
    return response({ ok: false, error: { code: 'PLUGIN_NOT_FOUND', message: 'no such plugin' } });
  };
  const server = createDirijenMcpServer({ env: BRIDGE_ENV, fetch });

  const list = parseTool(await call(server, 1, 'plugin_guide', {}));
  assert.equal(list.isError, false);
  const plugins = list.json['plugins'] as Array<Record<string, unknown>>;
  assert.equal(plugins[0]?.['id'], 'example-home-camera');
  assert.deepEqual(plugins[0]?.['tools'], ['status', 'pause', 'resume']);

  const guide = parseTool(await call(server, 2, 'plugin_guide', { plugin: 'example-home-camera' }));
  assert.equal(guide.isError, false);
  assert.match(String(guide.json['guide']), /Use status\/pause\/resume/);

  const executed = parseTool(
    await call(server, 3, 'plugin_execute', {
      plugin: 'example-home-camera',
      tool: 'pause',
      args: { minutes: 60 },
    }),
  );
  assert.equal(executed.isError, false);
  assert.equal(executed.json['state'], 'paused');
  assert.equal(executed.json['pausedMinutes'], 60);

  const canonical = parseTool(
    await call(server, 4, 'plugin_execute', {
      tool: 'example-home-camera.status',
      args: {},
    }),
  );
  assert.equal(canonical.isError, false);
  assert.equal(canonical.json['state'], 'active');

  assert.deepEqual(
    requests.map((request) => request.body),
    [
      { action: 'guide' },
      { action: 'guide', plugin: 'example-home-camera' },
      {
        action: 'execute',
        plugin: 'example-home-camera',
        tool: 'pause',
        args: { minutes: 60 },
      },
      { action: 'execute', tool: 'example-home-camera.status', args: {} },
    ],
  );
  assert.ok(
    requests.every((request) => request.init.headers['authorization'] === 'Bearer synthetic-test-token'),
  );
});

test('plugin_execute rejects recursion, missing tool, and non-object args before bridge', async () => {
  let calls = 0;
  const fetch: BridgeFetch = async () => {
    calls += 1;
    return response({ ok: true, result: {} });
  };
  const server = createDirijenMcpServer({ env: BRIDGE_ENV, fetch });
  const missing = parseTool(await call(server, 1, 'plugin_execute', {}));
  assert.equal(missing.isError, true);
  assert.equal(missing.json['code'], 'INVALID_PARAMS');

  const recursive = parseTool(await call(server, 2, 'plugin_execute', { tool: 'plugin_guide' }));
  assert.equal(recursive.isError, true);
  assert.equal(recursive.json['code'], 'INVALID_PARAMS');

  const badArgs = parseTool(
    await call(server, 3, 'plugin_execute', { tool: 'example-home-camera.pause', args: [] }),
  );
  assert.equal(badArgs.isError, true);
  assert.equal(badArgs.json['code'], 'INVALID_PARAMS');
  assert.equal(calls, 0);
});

test('plugin tools return PLUGINS_UNAVAILABLE when no host bridge is configured', async () => {
  const server = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
  });
  const guide = parseTool(await call(server, 1, 'plugin_guide', {}));
  assert.equal(guide.isError, true);
  assert.equal(guide.json['code'], 'PLUGINS_UNAVAILABLE');
  const execute = parseTool(await call(server, 2, 'plugin_execute', { tool: 'x.y' }));
  assert.equal(execute.isError, true);
  assert.equal(execute.json['code'], 'PLUGINS_UNAVAILABLE');
});

test('bridge plugin errors are structured and token-redacted', async () => {
  const fetch: BridgeFetch = async () =>
    response({
      ok: false,
      error: {
        code: 'PLUGIN_SCHEMA_INVALID',
        message: 'bad args for synthetic-test-token',
        nextStep: 'fix args',
      },
    });
  const server = createDirijenMcpServer({ env: BRIDGE_ENV, fetch });
  const result = parseTool(await call(server, 1, 'plugin_execute', { tool: 'example-home-camera.pause' }));
  assert.equal(result.isError, true);
  assert.equal(result.json['code'], 'PLUGIN_SCHEMA_INVALID');
  assert.equal(result.text.includes('synthetic-test-token'), false);
  assert.equal(result.json['nextStep'], 'fix args');
});

test('tools/list enriches plugin_guide and plugin_execute with active agent:tools plugins in a single fetch', async () => {
  let fetchCalls = 0;
  const fetch: BridgeFetch = async (url, init) => {
    fetchCalls += 1;
    assert.equal(url, 'http://127.0.0.1:43123/v1/plugin');
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    assert.deepEqual(body, { action: 'guide' });
    return response({
      ok: true,
      result: {
        ok: true,
        plugins: [
          {
            id: 'kanban',
            displayName: 'Kanban Board',
            summary: 'Global task board shared between you and agents.',
            toolNames: ['board_get', 'task_create', 'task_move'],
            stateScopes: ['global', 'workspace', 'session'],
          },
        ],
      },
    });
  };
  const server = createDirijenMcpServer({ env: BRIDGE_ENV, fetch });
  const listed = await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assert.ok(listed);
  assert.equal(fetchCalls, 1, 'tools/list fetches active plugins at most once');
  const tools = (listed['result'] as { tools: Array<{ name: string; description: string }> }).tools;
  assert.equal(tools.length, 28);
  const guideTool = tools.find((tool) => tool.name === 'plugin_guide');
  const executeTool = tools.find((tool) => tool.name === 'plugin_execute');
  assert.ok(guideTool);
  assert.ok(executeTool);
  assert.match(guideTool.description, /Active plugins with agent:tools:/);
  assert.match(guideTool.description, /kanban/);
  assert.match(guideTool.description, /Kanban Board/);
  assert.match(guideTool.description, /board_get, task_create, task_move/);
  assert.match(executeTool.description, /Active plugins: kanban\./);
});

test('tools/list falls back cleanly when bridge fails or has no active agent:tools plugins', async () => {
  const failingServer = createDirijenMcpServer({
    env: BRIDGE_ENV,
    fetch: async () => {
      throw new Error('bridge unreachable');
    },
  });
  const listedFailed = await failingServer.handleMessage(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  );
  assert.ok(listedFailed);
  const failedTools = (listedFailed['result'] as { tools: Array<{ name: string; description: string }> })
    .tools;
  const failedGuide = failedTools.find((tool) => tool.name === 'plugin_guide');
  assert.ok(failedGuide);
  assert.equal(failedGuide.description.includes('Active plugins'), false);

  const emptyServer = createDirijenMcpServer({
    env: BRIDGE_ENV,
    fetch: async () => response({ ok: true, result: { ok: true, plugins: [] } }),
  });
  const listedEmpty = await emptyServer.handleMessage(
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  );
  assert.ok(listedEmpty);
  const emptyTools = (listedEmpty['result'] as { tools: Array<{ name: string; description: string }> }).tools;
  const emptyGuide = emptyTools.find((tool) => tool.name === 'plugin_guide');
  assert.ok(emptyGuide);
  assert.equal(emptyGuide.description.includes('Active plugins'), false);
});

test('plugin description formatter stays bounded, sanitized, and crash-free across arbitrary plugin lists', () => {
  const baseGuide = 'Base guide.';
  const baseExec = 'Base execute.';
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          id: fc.string({ minLength: 1, maxLength: 40 }),
          displayName: fc.option(fc.string({ maxLength: 80 }), { nil: undefined }),
          summary: fc.option(fc.string({ maxLength: 200 }), { nil: undefined }),
          toolNames: fc.array(fc.string({ maxLength: 30 }), { maxLength: 20 }),
        }),
        { maxLength: 30 },
      ),
      (rawPlugins) => {
        const extracted = extractActivePluginsFromGuideResult({ ok: true, plugins: rawPlugins });
        const guideDesc = formatPluginGuideDescription(baseGuide, extracted);
        const execDesc = formatPluginExecuteDescription(baseExec, extracted);
        assert.ok(guideDesc.startsWith(baseGuide));
        assert.ok(execDesc.startsWith(baseExec));
        assert.ok(guideDesc.length - baseGuide.length <= MAX_GUIDE_APPENDED_CHARS);
        assert.ok(execDesc.length - baseExec.length <= MAX_EXECUTE_APPENDED_CHARS);
        assert.equal(/[\r\n\0]/.test(guideDesc), false);
        assert.equal(/[\r\n\0]/.test(execDesc), false);
      },
    ),
    { numRuns: 100 },
  );
});
