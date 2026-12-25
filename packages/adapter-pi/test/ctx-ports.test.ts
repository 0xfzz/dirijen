import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { IntegrationTarget } from '@dirijen/protocol/adapter';
import { createPiAdapter, listPiMcpServers, listPiSessions, readPiHistory } from '../src/index.ts';
import { createPiIntegrationMethods } from '../src/pi-mcp.ts';
import { createFakeCtx } from './fake-ctx.ts';

const HOME = '/fake/home';
const AGENT = '/fake/pi-agent';
const SESSIONS = '/fake/pi-sessions';
const CWD = '/fake/workspace';

test('pi MCP/session/history/commands work against a fake AdapterCtx with no host binaries', async () => {
  const sessionFile = [
    JSON.stringify({ type: 'session', id: 'ses-fake', cwd: CWD }),
    JSON.stringify({
      type: 'message',
      message: { role: 'user', content: [{ type: 'text', text: 'hello from fake' }] },
    }),
  ].join('\n');
  const ctx = createFakeCtx({
    homeDir: HOME,
    env: {
      HOME,
      PI_CODING_AGENT_DIR: AGENT,
      PI_CODING_AGENT_SESSION_DIR: SESSIONS,
    },
    files: {
      [`${AGENT}/mcp.json`]: JSON.stringify({
        mcpServers: { docs: { url: 'https://docs.example.com/mcp' } },
      }),
      [`${AGENT}/trust.json`]: JSON.stringify({ [CWD]: true }),
      [`${CWD}/.pi/mcp.json`]: JSON.stringify({ mcpServers: { local: { command: 'local-mcp' } } }),
      [`${SESSIONS}/--fake-workspace--/2026-01-01_ses-fake.jsonl`]: sessionFile,
      [`${HOME}/.agents/skills/global/SKILL.md`]: '---\nname: global\ndescription: Global\n---\n',
    },
  });

  const servers = await listPiMcpServers({ cwd: CWD, ctx });
  assert.deepEqual(
    servers.map((server) => server.name),
    ['docs', 'local'],
  );

  const sessions = await listPiSessions({ cwd: CWD, ctx });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.nativeId, 'ses-fake');
  assert.equal(sessions[0]?.title, 'hello from fake');

  const page = await readPiHistory({ nativeId: 'ses-fake', cwd: CWD, ctx });
  assert.equal(page.messages.length, 1);
  assert.equal(page.messages[0]?.role, 'user');

  const adapter = createPiAdapter({ ctx });
  const commands = await adapter.listCommands?.({ cwd: CWD });
  assert.equal(
    commands?.some((command) => command.name === 'compact'),
    true,
  );
});

test('pi integration skill install/inspect uses the injected filesystem', async () => {
  const ctx = createFakeCtx({ homeDir: HOME, env: { HOME } });
  const methods = createPiIntegrationMethods(ctx);
  const targets: IntegrationTarget[] = [
    { id: 'skill', kind: 'skill', name: 'pi-skill', skill: { content: '# pi skill\n' } },
  ];
  const before = await methods.inspectIntegrations({ targets, env: { HOME } });
  assert.equal(before[0]?.installed, false);
  await methods.installIntegration({ target: targets[0] as IntegrationTarget, env: { HOME } });
  assert.equal(
    await ctx.fs.readFile(join(HOME, '.agents', 'skills', 'pi-skill', 'SKILL.md'), 'utf8'),
    '# pi skill\n',
  );
  const after = await methods.inspectIntegrations({ targets, env: { HOME } });
  assert.equal(after[0]?.installed, true);
});
