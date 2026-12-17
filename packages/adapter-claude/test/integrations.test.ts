import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { IntegrationTarget } from '@dirijen/protocol/adapter';
import { createClaudeIntegrationMethods } from '../src/claude-mcp.ts';

const targets: IntegrationTarget[] = [
  {
    id: 'dirijen-recall-skill',
    kind: 'skill',
    name: 'dirijen-recall',
    skill: { content: '# recall skill\n' },
  },
  {
    id: 'dirijen-recall-mcp',
    kind: 'mcp',
    name: 'dirijen-recall',
    mcp: { name: 'dirijen-recall', transport: 'stdio', command: 'dirijen', args: ['recall', 'mcp'] },
  },
];

test('claude integrations inspect missing state, install user skill + MCP config, and report up-to-date', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-claude-integrations-'));
  const home = join(root, 'home');
  const cwd = join(root, 'workspace');
  try {
    await mkdir(home, { recursive: true });
    await mkdir(cwd, { recursive: true });
    const methods = createClaudeIntegrationMethods();
    const env = { HOME: home };

    const before = await methods.inspectIntegrations({ targets, cwd, env });
    assert.equal(
      before.every((status) => !status.installed && status.supported),
      true,
    );

    await methods.installIntegration({ target: targets[0] as IntegrationTarget, cwd, env });
    await methods.installIntegration({ target: targets[1] as IntegrationTarget, cwd, env });

    assert.equal(
      await readFile(join(home, '.agents', 'skills', 'dirijen-recall', 'SKILL.md'), 'utf8'),
      '# recall skill\n',
    );
    const config = JSON.parse(await readFile(join(home, '.claude.json'), 'utf8')) as {
      mcpServers: Record<string, { command?: string; args?: string[] }>;
    };
    assert.equal(config.mcpServers['dirijen-recall']?.command, 'dirijen');
    assert.deepEqual(config.mcpServers['dirijen-recall']?.args, ['recall', 'mcp']);

    const after = await methods.inspectIntegrations({ targets, cwd, env });
    assert.equal(
      after.every((status) => status.installed && status.upToDate === true),
      true,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
