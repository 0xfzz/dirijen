import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openExecSession } from '@dirijen/exec';
import type { SpawnOpts } from '@dirijen/protocol/adapter';
import { claudeSpec } from '../src/claude.ts';
import { createFakeCtx, fakeChild } from './fake-ctx.ts';

test('claude session MCP — staged --mcp-config carries the session spec and never edits user/project config', async () => {
  const home = '/fake/home';
  const cwd = '/fake/workspace';
  const tmp = '/fake/tmp';
  const userConfig = JSON.stringify({ mcpServers: { user: { command: 'user-mcp' } } });
  const projectConfig = JSON.stringify({ mcpServers: { project: { command: 'project-mcp' } } });
  const launched: Array<{ cmd: string; args: readonly string[] }> = [];
  const ctx = createFakeCtx({
    homeDir: home,
    cwd,
    tmpDir: tmp,
    env: { HOME: home },
    files: {
      [`${home}/.claude.json`]: userConfig,
      [`${cwd}/.mcp.json`]: projectConfig,
    },
    spawn: (cmd: string, args: string[], _opts: SpawnOpts) => {
      launched.push({ cmd, args });
      return fakeChild();
    },
  });

  const session = await openExecSession(ctx, claudeSpec, {
    sessionId: 'ses-claude-mcp',
    cwd,
    env: { HOME: home },
    mcpServers: [
      {
        name: 'dirijen',
        transport: 'stdio',
        command: 'dirijen',
        args: ['mcp'],
        env: [{ name: 'DIRIJEN_TOKEN', value: 'synthetic-token' }],
      },
    ],
  });
  let stagedPath: string | undefined;
  try {
    const call = launched[0];
    assert.ok(call);
    const flagIndex = call.args.indexOf('--mcp-config');
    assert.ok(flagIndex >= 0, 'session launch passes --mcp-config');
    stagedPath = call.args[flagIndex + 1];
    assert.ok(stagedPath?.startsWith(`${tmp}/`), 'payload is staged in the ephemeral temp dir');
    if (stagedPath === undefined) throw new Error('missing staged mcp config path');
    assert.equal(
      call.args.some((arg) => arg.includes('synthetic-token')),
      false,
    );

    const staged = JSON.parse(await ctx.fs.readFile(stagedPath, 'utf8')) as unknown;
    assert.deepEqual(staged, {
      mcpServers: {
        dirijen: {
          type: 'stdio',
          command: 'dirijen',
          args: ['mcp'],
          env: { DIRIJEN_TOKEN: 'synthetic-token' },
        },
      },
    });
    assert.equal(await ctx.fs.readFile(`${home}/.claude.json`, 'utf8'), userConfig);
    assert.equal(await ctx.fs.readFile(`${cwd}/.mcp.json`, 'utf8'), projectConfig);
  } finally {
    await session.close();
  }
  assert.ok(stagedPath);
  assert.equal(await ctx.fs.exists(stagedPath), false, 'the staged secret file is removed on close');
});
