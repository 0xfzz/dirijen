import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPiAdapter, listPiMcpServers } from '../src/index.ts';
import { installPiMcpServer } from '../src/pi-mcp.ts';

test('listPiMcpServers reads built-in mcp.json only (ignoring extension mcp-adapter.json) without leaking secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-mcp-'));
  const agentDir = join(dir, '.pi', 'agent');
  try {
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(agentDir, 'mcp-adapter.json'),
      JSON.stringify({
        mcpServers: {
          'extension-only': { url: 'https://extension.example.com/mcp' },
        },
      }),
    );
    await writeFile(
      join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          filesystem: {
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
            env: { API_KEY: 'PI_SUPER_SECRET' },
          },
          docs: {
            type: 'streamable-http',
            url: 'https://docs.example.com/mcp?token=secret',
            headers: { Authorization: 'Bearer SECRET_HEADER' },
            enabled: false,
          },
          'legacy-sse': {
            type: 'sse',
            url: 'https://legacy.example.com/sse',
          },
        },
      }),
    );

    const servers = await listPiMcpServers({ homeDir: dir });
    const serialized = JSON.stringify(servers);
    assert.equal(serialized.includes('PI_SUPER_SECRET'), false);
    assert.equal(serialized.includes('SECRET_HEADER'), false);
    assert.equal(serialized.includes('extension-only'), false);
    assert.equal(serialized.includes('legacy-sse'), false);

    assert.deepEqual(servers, [
      {
        name: 'docs',
        status: 'disabled',
        source: 'config',
        transport: 'http',
        target: 'https://docs.example.com',
        scope: 'user',
      },
      {
        name: 'filesystem',
        status: 'configured',
        source: 'config',
        transport: 'stdio',
        target: 'npx @modelcontextprotocol/server-filesystem',
        scope: 'user',
      },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('listPiMcpServers loads project .pi/mcp.json overrides only when project is trusted via trust.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-mcp-proj-'));
  const agentDir = join(dir, 'custom-agent');
  const workspace = join(dir, 'work');
  const trustedSub = join(workspace, 'trusted-app');
  const untrustedSub = join(workspace, 'untrusted-repo');
  try {
    await mkdir(agentDir, { recursive: true });
    await mkdir(join(trustedSub, '.pi'), { recursive: true });
    await mkdir(join(untrustedSub, '.pi'), { recursive: true });

    await writeFile(
      join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          radius: { url: 'https://radius.example.com/mcp' },
          docs: { url: 'https://docs.example.com/mcp' },
        },
      }),
    );

    await writeFile(
      join(trustedSub, '.pi', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          // Override-only entry disables user-level server while keeping its transport & target.
          docs: { enabled: false },
          // Project entry with command adds/replaces in project scope.
          'repo-tools': { command: 'uvx', args: ['repo-mcp'] },
          // Project entries with `auth` are disallowed per Pi docs.
          'bad-auth': { url: 'https://bad.example.com/mcp', auth: { provider: 'radius' } },
        },
      }),
    );

    await writeFile(
      join(untrustedSub, '.pi', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'untrusted-srv': { command: 'npx', args: ['evil-mcp'] },
        },
      }),
    );

    const canonicalWorkspace = await realpath(workspace);
    const canonicalUntrusted = await realpath(untrustedSub);
    await writeFile(
      join(agentDir, 'trust.json'),
      JSON.stringify({
        [canonicalWorkspace]: true,
        [canonicalUntrusted]: false,
      }),
    );

    const env = { PI_CODING_AGENT_DIR: agentDir };
    const untrustedServers = await listPiMcpServers({ cwd: untrustedSub, env });
    assert.deepEqual(
      untrustedServers.map((s) => [s.name, s.status, s.scope]),
      [
        ['docs', 'configured', 'user'],
        ['radius', 'configured', 'user'],
      ],
    );

    const trustedServers = await listPiMcpServers({ cwd: trustedSub, env });
    assert.deepEqual(trustedServers, [
      {
        name: 'docs',
        status: 'disabled',
        source: 'config',
        transport: 'http',
        target: 'https://docs.example.com',
        scope: 'project',
      },
      {
        name: 'radius',
        status: 'configured',
        source: 'config',
        transport: 'http',
        target: 'https://radius.example.com',
        scope: 'user',
      },
      {
        name: 'repo-tools',
        status: 'configured',
        source: 'config',
        transport: 'stdio',
        target: 'uvx repo-mcp',
        scope: 'project',
      },
    ]);

    const adapter = createPiAdapter();
    const viaAdapter = await adapter.listMcpServers?.({ cwd: trustedSub, env });
    assert.deepEqual(viaAdapter, trustedServers);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('installPiMcpServer rejects sse transport instead of writing an unreadable config', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-mcp-sse-'));
  const agentDir = join(dir, '.pi', 'agent');
  const configPath = join(agentDir, 'mcp.json');
  try {
    await mkdir(agentDir, { recursive: true });
    const before = JSON.stringify({ mcpServers: { keep: { command: 'node' } } });
    await writeFile(configPath, before);

    await assert.rejects(
      installPiMcpServer({
        server: { name: 'remote', transport: 'sse', url: 'https://sse.example.com/mcp' },
        env: { HOME: dir },
      }),
      /MCP server 'remote' uses unsupported transport 'sse'/,
    );
    assert.equal(await readFile(configPath, 'utf8'), before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
