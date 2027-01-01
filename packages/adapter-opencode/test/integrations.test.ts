import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { IntegrationTarget } from '@dirijen/protocol/adapter';
import { createOpencodeIntegrationMethods } from '../src/opencode-mcp.ts';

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

test('opencode integrations install skill + MCP config, preserve existing fields, and report status', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-opencode-integrations-'));
  const home = join(root, 'home');
  const cwd = join(root, 'workspace');
  const userDir = join(home, '.config', 'opencode');
  try {
    await mkdir(home, { recursive: true });
    await mkdir(cwd, { recursive: true });
    await mkdir(userDir, { recursive: true });
    await writeFile(
      join(userDir, 'opencode.jsonc'),
      '{\n  // keep this custom field\n  "theme": "dark",\n  "mcp": { "existing": { "type": "local", "command": ["echo"] } },\n}\n',
    );
    const methods = createOpencodeIntegrationMethods();
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
    const before = await methods.inspectIntegrations({ targets, cwd, env });
    assert.equal(
      before.every((status) => !status.installed && status.supported),
      true,
    );

    await methods.installIntegration({ target: targets[0] as IntegrationTarget, cwd, env });
    await methods.installIntegration({ target: targets[1] as IntegrationTarget, cwd, env });

    const config = JSON.parse(await readFile(join(userDir, 'opencode.jsonc'), 'utf8')) as {
      theme?: string;
      mcp: Record<string, { type?: string; command?: string[]; enabled?: boolean }>;
    };
    assert.equal(config.theme, 'dark');
    assert.equal(config.mcp['existing']?.type, 'local');
    assert.equal(config.mcp['dirijen-recall']?.type, 'local');
    assert.deepEqual(config.mcp['dirijen-recall']?.command, ['dirijen', 'recall', 'mcp']);
    assert.equal(config.mcp['dirijen-recall']?.enabled, true);

    const after = await methods.inspectIntegrations({ targets, cwd, env });
    assert.equal(
      after.every((status) => status.installed && status.upToDate === true),
      true,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
