import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compileRules } from '@dirijen/exec';
import { claudeSpec } from '../src/claude.ts';
import { extractClaudeMcpServers, listClaudeMcpServers } from '../src/claude-mcp.ts';

test('extractClaudeMcpServers captures init status and correlates mcp__<server>__<tool> tools', async () => {
  const commands = claudeSpec.commands;
  const mcp = claudeSpec.mcp;
  const mapLine = compileRules(claudeSpec.rules, {
    format: 'ndjson',
    structured: false,
    attention: { interactive: false, canAsk: false, onNoAnswer: 'deny' },
    cwd: '/tmp',
    ...(commands === undefined ? {} : { commands }),
    ...(mcp === undefined ? {} : { mcp }),
  });

  const initFrame = JSON.stringify({
    type: 'system',
    subtype: 'init',
    session_id: 'claude-1',
    cwd: '/tmp',
    slash_commands: ['compact'],
    tools: [
      'Bash',
      'mcp__claude_ai_Claude_Docs__batch',
      'mcp__claude_ai_Claude_Docs__search',
      'mcp__issue-tracker__list_projects',
    ],
    mcp_servers: [
      { name: 'claude.ai Claude Docs', status: 'connected', source: 'claudeai' },
      { name: 'claude.ai Google Drive', status: 'needs-auth', source: 'claudeai' },
      { name: 'demo', status: 'failed', source: 'dynamic', error: 'ENOENT' },
      { name: 'issue-tracker', status: 'connected', source: 'user' },
    ],
  });

  const events = await mapLine(initFrame);
  const mcpEvent = events.find((event) => event.type === 'mcp.servers');
  assert.ok(mcpEvent && mcpEvent.type === 'mcp.servers');
  assert.deepEqual(mcpEvent.servers, [
    {
      name: 'claude.ai Claude Docs',
      status: 'connected',
      source: 'runtime',
      scope: 'claudeai',
      tools: ['batch', 'search'],
    },
    {
      name: 'claude.ai Google Drive',
      status: 'needs_auth',
      source: 'runtime',
      scope: 'claudeai',
    },
    {
      name: 'demo',
      status: 'failed',
      source: 'runtime',
      scope: 'dynamic',
      error: 'ENOENT',
    },
    {
      name: 'issue-tracker',
      status: 'connected',
      source: 'runtime',
      scope: 'user',
      tools: ['list_projects'],
    },
  ]);

  assert.equal(extractClaudeMcpServers({ type: 'assistant' }), undefined);
});

test('listClaudeMcpServers reads ~/.claude.json + <cwd>/.mcp.json and redacts env secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-claude-mcp-'));
  const homeDir = join(dir, 'home');
  const cwd = join(dir, 'project');
  try {
    await mkdir(homeDir, { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(
      join(homeDir, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          tracker: { command: 'node', args: ['tracker.js'], env: { API_TOKEN: 'SECRET_CLAUDE_ENV' } },
          legacy: { command: 'npx', args: ['-y', '@mcp/legacy'] },
        },
        projects: {
          [cwd]: {
            disabledMcpServers: ['legacy'],
            mcpServers: {
              localOnly: { type: 'http', url: 'https://user:pw@local.dev/mcp?secret=1' },
            },
          },
        },
      }),
    );
    await writeFile(
      join(cwd, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          projDb: { command: 'npx', args: ['-y', '@mcp/postgres'] },
        },
      }),
    );

    const servers = await listClaudeMcpServers({ cwd, homeDir });
    const raw = JSON.stringify(servers);
    assert.equal(raw.includes('SECRET_CLAUDE_ENV'), false);
    assert.equal(raw.includes('pw'), false);
    assert.equal(raw.includes('secret=1'), false);

    assert.equal(servers.find((s) => s.name === 'legacy')?.status, 'disabled');
    assert.equal(servers.find((s) => s.name === 'tracker')?.scope, 'user');
    assert.equal(servers.find((s) => s.name === 'projDb')?.scope, 'project');
    assert.equal(servers.find((s) => s.name === 'localOnly')?.target, 'https://local.dev');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
