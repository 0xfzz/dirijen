import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUILTIN_TOOL_CONTRIBUTIONS, createIntegrationRegistry } from '../src/server/builtin-tools.ts';

test('host-shipped integration catalog is empty and generic registry contributions still load', async () => {
  assert.deepEqual(BUILTIN_TOOL_CONTRIBUTIONS, []);
  const empty = createIntegrationRegistry({ skillsDir: '/workspace/skills', env: {} });
  assert.equal(empty.size, 0);
  assert.deepEqual(await empty.targets(), []);

  const registry = createIntegrationRegistry({
    skillsDir: '/workspace/skills',
    env: { DIRIJEN_BIN: '/opt/dirijen' },
    contributions: [
      {
        id: 'custom-skill',
        kind: 'skill',
        name: 'custom-skill',
        title: 'Custom skill',
        description: 'Registered by an embedding host',
        async load() {
          return { skill: { content: '# Custom\n' } };
        },
      },
      {
        id: 'custom-mcp',
        kind: 'mcp',
        name: 'custom-mcp',
        title: 'Custom MCP',
        description: 'Registered by an embedding host',
        async load({ bin, skillsDir }) {
          if (skillsDir === null) throw new Error('missing skills dir');
          return { mcp: { name: 'custom-mcp', transport: 'stdio', command: bin, args: ['serve'] } };
        },
      },
      {
        id: 'both-payload',
        kind: 'skill',
        name: 'both-payload',
        title: 'Both payload',
        description: 'Skill payload wins over MCP payload',
        async load({ bin }) {
          return {
            skill: { content: 'skill-wins' },
            mcp: { name: 'both-payload', transport: 'stdio', command: bin, args: [] },
          };
        },
      },
    ],
  });
  const targets = await registry.targets();
  assert.deepEqual(
    targets.map((target) => target.id),
    ['custom-skill', 'custom-mcp', 'both-payload'],
  );
  assert.equal(targets[0]?.skill?.content, '# Custom\n');
  assert.equal(targets[1]?.mcp?.command, '/opt/dirijen');
  assert.equal(targets[2]?.skill?.content, 'skill-wins');
  assert.equal(targets[2]?.mcp, undefined);
});
