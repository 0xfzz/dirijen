import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listAgyMcpServers, parseAgyMcpTable } from '../src/agy-mcp.ts';

test('listAgyMcpServers reads ~/.gemini/antigravity/mcp_config.json without leaking env secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-agy-mcp-'));
  const agyDir = join(dir, '.gemini', 'antigravity');
  try {
    await mkdir(agyDir, { recursive: true });
    await writeFile(
      join(agyDir, 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          'issue-tracker': {
            command: '/home/tester/mcp/tracker/run.sh',
            env: { TRACKER_PASSWORD: 'SUPER_SECRET_PASSWORD' },
          },
          'google-sheets': {
            command: 'uvx',
            args: ['mcp-google-sheets'],
            disabled: true,
          },
        },
      }),
    );

    const servers = await listAgyMcpServers({ homeDir: dir });
    assert.equal(JSON.stringify(servers).includes('SUPER_SECRET_PASSWORD'), false);
    const viaEnv = await listAgyMcpServers({ env: { HOME: dir } });
    assert.deepEqual(viaEnv, servers);
    assert.deepEqual(servers, [
      {
        name: 'issue-tracker',
        status: 'configured',
        source: 'config',
        transport: 'stdio',
        target: 'run.sh',
        scope: 'user',
      },
      {
        name: 'google-sheets',
        status: 'disabled',
        source: 'config',
        transport: 'stdio',
        target: 'uvx mcp-google-sheets',
        scope: 'user',
      },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('listAgyMcpServers falls back to agy mcp list table parser when config file is absent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-agy-mcp-fallback-'));
  try {
    const sampleTable = [
      'NAME            TYPE    STATUS   COMMAND/URL',
      'issue-tracker   stdio   enabled  /opt/mcp/run.sh --token=secret',
      'docs-http       http    enabled  https://docs.example.com/mcp?k=1',
    ].join('\n');

    assert.equal(parseAgyMcpTable(sampleTable).length, 2);

    const servers = await listAgyMcpServers({
      homeDir: dir,
      runListCli: async () => sampleTable,
    });
    assert.equal(JSON.stringify(servers).includes('secret'), false);
    assert.equal(servers[0]?.target, 'run.sh');
    assert.equal(servers[1]?.target, 'https://docs.example.com');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
