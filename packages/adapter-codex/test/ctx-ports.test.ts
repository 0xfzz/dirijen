import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { IntegrationTarget } from '@dirijen/protocol/adapter';
import { listCodexCommands } from '../src/codex.ts';
import { createCodexIntegrationMethods, listCodexMcpServers } from '../src/codex-mcp.ts';
import { createFakeCtx, fakeChild } from './fake-ctx.ts';

const HOME = '/fake/home';
const CWD = '/fake/workspace';

test('codex commands/MCP discovery run on the injected AdapterCtx filesystem and child', async () => {
  const ctx = createFakeCtx({
    homeDir: HOME,
    env: { HOME, CODEX_HOME: `${HOME}/.codex` },
    files: {
      [`${CWD}/.codex/skills/local/SKILL.md`]: '---\nname: local-skill\ndescription: Local\n---\n',
    },
    spawn: () =>
      fakeChild(
        JSON.stringify({
          servers: [{ name: 'remote', transport: { url: 'https://mcp.example.com' }, enabled: true }],
        }),
      ),
  });

  const commands = await listCodexCommands({ cwd: CWD, ctx });
  assert.equal(
    commands.some((command) => command.name === 'local-skill'),
    true,
  );

  const servers = await listCodexMcpServers({ binary: 'codex', ctx });
  assert.equal(servers.length, 1);
  assert.equal(servers[0]?.name, 'remote');
});

test('codex integration skill install/inspect uses only the injected filesystem', async () => {
  const ctx = createFakeCtx({ homeDir: HOME, env: { HOME } });
  const methods = createCodexIntegrationMethods('codex', ctx);
  const targets: IntegrationTarget[] = [
    { id: 'skill', kind: 'skill', name: 'codex-skill', skill: { content: '# codex\n' } },
  ];
  const before = await methods.inspectIntegrations({ targets, env: { HOME } });
  assert.equal(before[0]?.installed, false);
  await methods.installIntegration({ target: targets[0] as IntegrationTarget, env: { HOME } });
  assert.equal(await ctx.fs.readFile(`${HOME}/.agents/skills/codex-skill/SKILL.md`, 'utf8'), '# codex\n');
  const after = await methods.inspectIntegrations({ targets, env: { HOME } });
  assert.equal(after[0]?.installed, true);
});
