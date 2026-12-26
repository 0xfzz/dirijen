import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { capabilitiesFor } from '@dirijen/exec';
import { createCodexAppServer } from '../src/app-server.ts';
import { codexSpec } from '../src/codex.ts';
import { codexThreadMcpConfig } from '../src/codex-app-server-pure.ts';

const STUB = `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const logPath = process.argv[2];
const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  appendFileSync(logPath, JSON.stringify(message) + '\\n');
  if (message.method === 'initialize') {
    send({ id: message.id, result: { userAgent: 'stub' } });
    return;
  }
  if (
    message.method === 'thread/start' ||
    message.method === 'thread/resume' ||
    message.method === 'thread/fork'
  ) {
    send({ id: message.id, result: { thread: { id: 'thread_stub' } } });
    return;
  }
  if (message.method === 'mcpServerStatus/list') {
    send({ id: message.id, result: { data: [] } });
    return;
  }
  send({ id: message.id, result: {} });
});
`;

const LAUNCH_MCP = [
  {
    name: 'dirijen',
    transport: 'stdio' as const,
    command: 'dirijen',
    args: ['mcp'],
    env: [{ name: 'DIRIJEN_TOKEN', value: 'synthetic-token' }],
  },
  {
    name: 'docs',
    transport: 'http' as const,
    url: 'https://docs.example.com/mcp',
  },
];

interface RpcRecord {
  method?: string;
  params?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRecords(text: string): RpcRecord[] {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line): RpcRecord => {
      const value: unknown = JSON.parse(line);
      if (!isRecord(value)) return {};
      const method = typeof value['method'] === 'string' ? value['method'] : undefined;
      const params = isRecord(value['params']) ? value['params'] : undefined;
      return { ...(method === undefined ? {} : { method }), ...(params === undefined ? {} : { params }) };
    });
}

test('codex session MCP — app-server advertises mcp and maps specs to thread config overrides', () => {
  const appServer = createCodexAppServer();
  assert.equal(appServer.capabilities.mcp, true);
  assert.equal(capabilitiesFor(codexSpec, { selectModel: true }).mcp, false);
  assert.equal(codexSpec.launch.mcpConfig, undefined, 'the one-shot exec wrapper stays config-only');

  assert.equal(codexThreadMcpConfig(undefined), undefined);
  assert.equal(codexThreadMcpConfig([]), undefined);
  assert.equal(codexThreadMcpConfig([{ name: '', transport: 'stdio', command: 'node' }]), undefined);

  assert.deepEqual(codexThreadMcpConfig(LAUNCH_MCP), {
    dirijen: {
      command: 'dirijen',
      args: ['mcp'],
      env: { DIRIJEN_TOKEN: 'synthetic-token' },
    },
    docs: { url: 'https://docs.example.com/mcp' },
  });

  const protoSafe = codexThreadMcpConfig([
    {
      name: '__proto__',
      transport: 'stdio',
      command: 'node',
      env: [{ name: '__proto__', value: 'value' }],
    },
  ]);
  assert.ok(protoSafe);
  assert.equal(Object.hasOwn(protoSafe, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(protoSafe), Object.prototype);
});

test('codex session MCP — thread launch carries config overrides and never writes user/project config', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-codex-session-mcp-'));
  const home = join(dir, 'home');
  const work = join(dir, 'workspace');
  const stub = join(dir, 'stub-app-server.mjs');
  const userConfigPath = join(home, 'config.toml');
  const projectConfigPath = join(work, '.codex', 'config.toml');
  const userConfig = 'model = "gpt-6-luna"\n';
  const projectConfig = '# synthetic project config\n';
  try {
    await mkdir(home, { recursive: true });
    await mkdir(join(work, '.codex'), { recursive: true });
    await writeFile(stub, STUB);
    await writeFile(userConfigPath, userConfig);
    await writeFile(projectConfigPath, projectConfig);

    const variants: Array<{
      label: string;
      method: string;
      resume?: string;
      fork?: string;
      withMcp: boolean;
    }> = [
      { label: 'start', method: 'thread/start', withMcp: true },
      { label: 'resume', method: 'thread/resume', resume: 'thread-parent', withMcp: true },
      { label: 'fork', method: 'thread/fork', fork: 'thread-parent', withMcp: true },
      { label: 'no-mcp', method: 'thread/start', withMcp: false },
    ];

    for (const variant of variants) {
      const logPath = join(dir, `${variant.label}.jsonl`);
      const adapter = createCodexAppServer({ argv: [process.execPath, stub, logPath] });
      const session = await adapter.openSession?.({
        sessionId: `ses-codex-${variant.label}`,
        cwd: work,
        env: { ...process.env, CODEX_HOME: home },
        ...(variant.resume === undefined ? {} : { resume: variant.resume }),
        ...(variant.fork === undefined ? {} : { fork: variant.fork }),
        ...(variant.withMcp ? { mcpServers: LAUNCH_MCP } : {}),
      });
      assert.ok(session);
      await session.mcpServers?.();
      await session.close();

      const records = parseRecords(await readFile(logPath, 'utf8'));
      const lifecycle = records.find((record) => record.method === variant.method);
      assert.ok(lifecycle, `${variant.label} sends ${variant.method}`);
      const config = lifecycle.params?.['config'];
      if (variant.withMcp) {
        assert.deepEqual(config, {
          mcp_servers: {
            dirijen: {
              command: 'dirijen',
              args: ['mcp'],
              env: { DIRIJEN_TOKEN: 'synthetic-token' },
            },
            docs: { url: 'https://docs.example.com/mcp' },
          },
        });
      } else {
        assert.equal(config, undefined);
      }

      const statusRequest = records.find((record) => record.method === 'mcpServerStatus/list');
      assert.ok(statusRequest, 'live MCP status queries the thread-scoped status');
      assert.equal(statusRequest.params?.['threadId'], 'thread_stub');
    }

    const userAfter = await readFile(userConfigPath, 'utf8');
    const projectAfter = await readFile(projectConfigPath, 'utf8');
    assert.equal(userAfter, userConfig);
    assert.equal(projectAfter, projectConfig);
    assert.equal(userAfter.includes('synthetic-token'), false);
    assert.equal(projectAfter.includes('synthetic-token'), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
