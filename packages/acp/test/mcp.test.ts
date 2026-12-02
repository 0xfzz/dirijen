import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineAcpAdapter } from '../src/define.ts';

test('defineAcpAdapter forwards BaseSpec.mcpServers to adapter.listMcpServers', async () => {
  const adapter = defineAcpAdapter({
    id: 'acp-mcp-test',
    name: 'ACP MCP Test',
    argv: ['node', '-e', '0'],
    probe: { binary: 'node' },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async mcpServers({ cwd }) {
      return [
        {
          name: 'sheets',
          status: 'configured',
          source: 'config',
          transport: 'stdio',
          target: 'google-sheets',
          scope: cwd ? 'project' : 'user',
        },
      ];
    },
  });

  const servers = await adapter.listMcpServers?.({ cwd: '/tmp/proj' });
  assert.deepEqual(servers, [
    {
      name: 'sheets',
      status: 'configured',
      source: 'config',
      transport: 'stdio',
      target: 'google-sheets',
      scope: 'project',
    },
  ]);
});
