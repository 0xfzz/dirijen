import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { IntegrationTarget } from '@dirijen/protocol/adapter';
import { listClaudeCommands } from '../src/claude.ts';
import { readClaudeHistory } from '../src/claude-history.ts';
import { createClaudeIntegrationMethods, listClaudeMcpServers } from '../src/claude-mcp.ts';
import { listClaudeSessions } from '../src/claude-sessions.ts';
import { createFakeCtx } from './fake-ctx.ts';

const HOME = '/fake/home';
const CWD = '/fake/workspace';

test('claude MCP/session/history/commands read only the injected AdapterCtx filesystem', async () => {
  const transcript = [
    JSON.stringify({ type: 'last-prompt', lastPrompt: 'Fix the build' }),
    JSON.stringify({ type: 'attachment', cwd: CWD }),
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'fix it' }] },
    }),
  ].join('\n');
  const ctx = createFakeCtx({
    homeDir: HOME,
    env: { HOME },
    files: {
      [`${HOME}/.claude.json`]: JSON.stringify({
        mcpServers: { tracker: { command: 'node', args: ['tracker.js'] } },
      }),
      [`${CWD}/.mcp.json`]: JSON.stringify({
        mcpServers: { project: { command: 'npx', args: ['-y', 'project-mcp'] } },
      }),
      [`${HOME}/.claude/projects/-fake-workspace/11111111-1111-1111-1111-111111111111.jsonl`]: transcript,
      [`${HOME}/.claude/commands/review.md`]: '---\ndescription: review code\n---\n',
    },
  });

  const servers = await listClaudeMcpServers({ cwd: CWD, ctx });
  assert.deepEqual(
    servers.map((server) => server.name),
    ['project', 'tracker'],
  );

  const sessions = await listClaudeSessions({ cwd: CWD, ctx });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.title, 'Fix the build');
  assert.equal(sessions[0]?.cwd, CWD);

  const page = await readClaudeHistory({
    nativeId: '11111111-1111-1111-1111-111111111111',
    env: { HOME },
    ctx,
  });
  assert.equal(page.messages.length, 1);
  assert.equal(page.messages[0]?.role, 'user');

  const commands = await listClaudeCommands({ cwd: CWD, ctx });
  assert.equal(
    commands.some((command) => command.name === 'review'),
    true,
  );
});

test('claude integration skill install/inspect stays inside the injected filesystem', async () => {
  const ctx = createFakeCtx({ homeDir: HOME, env: { HOME } });
  const methods = createClaudeIntegrationMethods(ctx);
  const targets: IntegrationTarget[] = [
    {
      id: 'skill',
      kind: 'skill',
      name: 'recall-skill',
      skill: { content: '# skill\n' },
    },
  ];
  const before = await methods.inspectIntegrations({ targets, env: { HOME } });
  assert.equal(before[0]?.installed, false);
  await methods.installIntegration({ target: targets[0] as IntegrationTarget, env: { HOME } });
  assert.equal(
    await ctx.fs.readFile(join(HOME, '.agents', 'skills', 'recall-skill', 'SKILL.md'), 'utf8'),
    '# skill\n',
  );
  const after = await methods.inspectIntegrations({ targets, env: { HOME } });
  assert.equal(after[0]?.installed, true);
  assert.equal(after[0]?.upToDate, true);
});
