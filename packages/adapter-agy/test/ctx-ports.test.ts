import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { IntegrationTarget } from '@dirijen/protocol/adapter';
import { listAgyCommands } from '../src/agy.ts';
import { createAgyIntegrationMethods, listAgyMcpServers } from '../src/agy-mcp.ts';
import { listAgyConversations, workspaceDirs } from '../src/agy-sessions.ts';
import { createFakeCtx, fakeChild } from './fake-ctx.ts';

const HOME = '/fake/home';
const PROFILE = '/fake/profile';

test('agy MCP/sessions/commands read only the injected AdapterCtx filesystem', async () => {
  const table = [
    'Saved conversations: 1 (total 1 MB)',
    '',
    'ID                                    SIZE     MODIFIED          STATUS  TITLE',
    '53aec552-8ed0-49ef-a390-8e7fc933e8aa  1.0 MB   2026-11-28 00:23  idle    Fake Chat',
  ].join('\n');
  const ctx = createFakeCtx({
    homeDir: HOME,
    env: { HOME },
    files: {
      [`${PROFILE}/mcp_config.json`]: JSON.stringify({
        mcpServers: { tracker: { command: 'tracker-mcp' } },
      }),
      [`${HOME}/.gemini/app/cache/conversation_metadata.json`]: JSON.stringify({
        conversations: {
          '53aec552-8ed0-49ef-a390-8e7fc933e8aa': {
            summary: { WorkspaceURIs: ['file:///fake/workspace'] },
          },
        },
      }),
      [`${PROFILE}/skills/agy-skill/SKILL.md`]: '---\nname: agy-skill\ndescription: Agy\n---\n',
    },
    spawn: () => fakeChild(table),
  });

  const dirs = await workspaceDirs(`${HOME}/.gemini`, undefined, ctx);
  assert.equal(dirs.get('53aec552-8ed0-49ef-a390-8e7fc933e8aa'), '/fake/workspace');

  const sessions = await listAgyConversations({ appDataDir: PROFILE, ctx });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.nativeId, '53aec552-8ed0-49ef-a390-8e7fc933e8aa');
  assert.equal(sessions[0]?.title, 'Fake Chat');

  const servers = await listAgyMcpServers({ appDataDir: PROFILE, ctx });
  assert.deepEqual(
    servers.map((server) => server.name),
    ['tracker'],
  );

  const commands = await listAgyCommands({ appDataDir: PROFILE, ctx });
  assert.equal(
    commands.some((command) => command.name === 'skill:agy-skill'),
    true,
  );
});

test('agy integration skill install/inspect uses only the injected filesystem', async () => {
  const ctx = createFakeCtx({ homeDir: HOME, env: { HOME } });
  const methods = createAgyIntegrationMethods(undefined, ctx);
  const targets: IntegrationTarget[] = [
    { id: 'skill', kind: 'skill', name: 'agy-skill', skill: { content: '# agy\n' } },
  ];
  const before = await methods.inspectIntegrations({ targets, env: { HOME } });
  assert.equal(before[0]?.installed, false);
  await methods.installIntegration({ target: targets[0] as IntegrationTarget, env: { HOME } });
  assert.equal(
    await ctx.fs.readFile(join(HOME, '.agents', 'skills', 'agy-skill', 'SKILL.md'), 'utf8'),
    '# agy\n',
  );
  const after = await methods.inspectIntegrations({ targets, env: { HOME } });
  assert.equal(after[0]?.installed, true);
});
