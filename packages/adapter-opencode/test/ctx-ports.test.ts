import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { IntegrationTarget } from '@dirijen/protocol/adapter';
import { createAdapter } from '../src/index.ts';
import { listOpencodeCommands } from '../src/opencode.ts';
import { readOpencodeHistory } from '../src/opencode-history.ts';
import { createOpencodeIntegrationMethods, listOpencodeMcpServers } from '../src/opencode-mcp.ts';
import { createFakeCtx, fakeChild } from './fake-ctx.ts';

const HOME = '/fake/home';
const CWD = '/fake/workspace';

test('opencode MCP/commands/history run on the injected AdapterCtx filesystem and child', async () => {
  const exportDoc = {
    messages: [
      { id: 'u1', time: { created: 5 }, type: 'user', text: 'hi' },
      { id: 'a1', time: { created: 6 }, type: 'assistant', text: 'hello' },
    ],
  };
  const ctx = createFakeCtx({
    homeDir: HOME,
    env: { HOME },
    files: {
      [`${HOME}/.config/opencode/opencode.jsonc`]: `{
        // comment
        "mcp": { "user-server": { "type": "local", "command": ["user-mcp"] } }
      }`,
      [`${CWD}/opencode.json`]: JSON.stringify({
        mcp: { 'project-server': { type: 'local', command: ['project-mcp'] } },
      }),
      [`${CWD}/.opencode/commands/check.md`]: '---\ndescription: run checks\n---\n',
    },
    spawn: () => fakeChild(JSON.stringify(exportDoc)),
  });

  const servers = await listOpencodeMcpServers({ cwd: CWD, ctx });
  assert.deepEqual(
    servers.map((server) => server.name),
    ['project-server', 'user-server'],
  );

  const commands = await listOpencodeCommands({ cwd: CWD, ctx });
  assert.equal(
    commands.some((command) => command.name === 'check'),
    true,
  );

  const history = await readOpencodeHistory({ nativeId: 'ses_1', ctx });
  assert.deepEqual(
    history.messages.map((message) => message.role),
    ['user', 'assistant'],
  );

  const adapter = createAdapter({ ctx });
  assert.equal(adapter.id, 'opencode');
});

test('opencode integration skill install/inspect uses only the injected filesystem', async () => {
  const ctx = createFakeCtx({ homeDir: HOME, env: { HOME } });
  const methods = createOpencodeIntegrationMethods(ctx);
  const targets: IntegrationTarget[] = [
    { id: 'skill', kind: 'skill', name: 'oc-skill', skill: { content: '# opencode skill\n' } },
  ];
  const before = await methods.inspectIntegrations({ targets, env: { HOME } });
  assert.equal(before[0]?.installed, false);
  await methods.installIntegration({ target: targets[0] as IntegrationTarget, env: { HOME } });
  assert.equal(
    await ctx.fs.readFile(`${HOME}/.agents/skills/oc-skill/SKILL.md`, 'utf8'),
    '# opencode skill\n',
  );
  const after = await methods.inspectIntegrations({ targets, env: { HOME } });
  assert.equal(after[0]?.installed, true);
  assert.equal(after[0]?.upToDate, true);
});
