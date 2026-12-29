import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, McpServerSpec } from '@dirijen/protocol/adapter';
import { installClaudeMcpServer } from '../src/claude-mcp.ts';

const server = (name: string): McpServerSpec => ({
  name,
  transport: 'stdio',
  command: 'node',
  args: [`${name}.js`],
});

test('same-file Claude installs serialize read/merge/write and preserve unknown config', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-claude-config-race-'));
  const path = join(home, '.claude.json');
  const initial = {
    unknownRoot: { keep: true },
    mcpServers: {
      existing: { command: 'external', args: ['--future-option'], futureOption: { enabled: true } },
    },
  };
  let stored = `${JSON.stringify(initial)}\n`;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let markFirstWrite!: () => void;
  const firstWrite = new Promise<void>((resolve) => {
    markFirstWrite = resolve;
  });
  let writes = 0;
  try {
    await mkdir(home, { recursive: true });
    await writeFile(path, stored);
    const base = createCtx({ quiet: true });
    const ctx: AdapterCtx = {
      ...base,
      fs: {
        ...base.fs,
        readFile: ((target: string, encoding?: 'utf8') => {
          if (target === path && encoding === 'utf8') return Promise.resolve(stored);
          return encoding === undefined ? base.fs.readFile(target) : base.fs.readFile(target, encoding);
        }) as AdapterCtx['fs']['readFile'],
        write: async (target, data) => {
          if (target !== path) return base.fs.write(target, data);
          writes += 1;
          if (writes === 1) {
            markFirstWrite();
            await firstGate;
          }
          stored = data;
        },
      },
    };
    const opts = { env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: home }, ctx };
    const first = installClaudeMcpServer({ ...opts, server: server('first') });
    await firstWrite;
    const second = installClaudeMcpServer({ ...opts, server: server('second') });
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseFirst();
    assert.deepEqual(await Promise.all([first, second]), [{ location: path }, { location: path }]);

    const final = JSON.parse(stored) as Record<string, unknown>;
    assert.deepEqual(final['unknownRoot'], { keep: true });
    const servers = final['mcpServers'] as Record<string, Record<string, unknown>>;
    assert.deepEqual(Object.keys(servers).sort(), ['existing', 'first', 'second']);
    assert.deepEqual(servers['existing'], initial.mcpServers.existing);
    assert.deepEqual(servers['first']?.['args'], ['first.js']);
    assert.deepEqual(servers['second']?.['args'], ['second.js']);
  } finally {
    releaseFirst();
    await rm(home, { recursive: true, force: true });
  }
});
