import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { IntegrationTarget } from '@dirijen/protocol/adapter';
import { createCodexIntegrationMethods, installCodexMcpServer } from '../src/codex-mcp.ts';

test('codex MCP install uses the harness config command and skill install is portable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-codex-integrations-'));
  const home = join(root, 'home');
  const cwd = join(root, 'workspace');
  try {
    await mkdir(home, { recursive: true });
    await mkdir(cwd, { recursive: true });
    const calls: Array<{ binary: string; argv: readonly string[]; env?: Record<string, string> }> = [];
    const result = await installCodexMcpServer({
      server: {
        name: 'dirijen-recall',
        transport: 'stdio',
        command: 'dirijen',
        args: ['recall', 'mcp'],
      },
      cwd,
      env: { HOME: home },
      binary: 'codex-custom',
      runCli: async (binary, argv, opts) => {
        calls.push({ binary, argv, ...(opts?.env ? { env: opts.env } : {}) });
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    assert.equal(result.location, 'codex user config');
    assert.deepEqual(calls[0]?.binary, 'codex-custom');
    assert.deepEqual(calls[0]?.argv, ['mcp', 'add', 'dirijen-recall', '--', 'dirijen', 'recall', 'mcp']);

    const methods = createCodexIntegrationMethods();
    const skill: IntegrationTarget = {
      id: 'dirijen-recall-skill',
      kind: 'skill',
      name: 'dirijen-recall',
      skill: { content: '# recall skill\n' },
    };
    await methods.installIntegration({ target: skill, cwd, env: { HOME: home } });
    assert.equal(
      await readFile(join(home, '.agents', 'skills', 'dirijen-recall', 'SKILL.md'), 'utf8'),
      '# recall skill\n',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
