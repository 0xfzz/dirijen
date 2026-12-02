import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyMcpStartupUpdate,
  mcpStatusesFromListResponse,
  parseCodexMcpListJson,
} from '../src/codex-mcp.ts';

test('codex MCP mappers convert list responses and startupStatus notifications cleanly', () => {
  const initial = mcpStatusesFromListResponse({
    data: [
      {
        name: 'docs',
        runtimeStatus: 'starting',
        authStatus: 'oAuth',
        httpOrigin: 'https://user:secret@docs.example.com/mcp?foo=bar',
        tools: { search: {}, fetch: {} },
      },
      {
        name: 'drive',
        runtimeStatus: 'notStarted',
        authStatus: 'notLoggedIn',
      },
    ],
  });

  assert.deepEqual(initial, [
    {
      name: 'docs',
      status: 'connecting',
      source: 'runtime',
      transport: 'http',
      target: 'https://docs.example.com',
      tools: ['fetch', 'search'],
    },
    {
      name: 'drive',
      status: 'needs_auth',
      source: 'runtime',
    },
  ]);

  const ready = applyMcpStartupUpdate(initial, {
    threadId: 't1',
    name: 'docs',
    status: 'ready',
  });
  assert.ok(ready);
  assert.equal(ready.find((s) => s.name === 'docs')?.status, 'connected');
  assert.equal(ready.find((s) => s.name === 'docs')?.target, 'https://docs.example.com');

  const failed = applyMcpStartupUpdate(ready, {
    threadId: 't1',
    name: 'docs',
    status: 'failed',
    error: 'connection refused',
  });
  assert.equal(failed?.find((s) => s.name === 'docs')?.status, 'failed');
  assert.equal(failed?.find((s) => s.name === 'docs')?.error, 'connection refused');
});

test('parseCodexMcpListJson parses JSON list while redacting credentials', () => {
  const parsed = parseCodexMcpListJson(
    JSON.stringify([
      {
        name: 'linear',
        enabled: true,
        transport: { type: 'streamable_http', url: 'https://mcp.linear.app/sse?token=XYZ' },
      },
      {
        name: 'local',
        enabled: false,
        transport: { type: 'stdio', command: 'npx', args: ['-y', '@org/mcp-local'] },
      },
    ]),
  );

  assert.equal(JSON.stringify(parsed).includes('XYZ'), false);
  assert.deepEqual(parsed, [
    {
      name: 'linear',
      status: 'configured',
      source: 'config',
      scope: 'user',
      transport: 'http',
      target: 'https://mcp.linear.app',
    },
    {
      name: 'local',
      status: 'disabled',
      source: 'config',
      scope: 'user',
      transport: 'stdio',
      target: 'npx @org/mcp-local',
    },
  ]);
});
