import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirijen } from '@dirijen/runtime';
import { createPiAdapter } from '../src/index.ts';
import {
  PI_SESSION_MCP_ENV,
  PI_SESSION_MCP_EXTENSION_PATH,
  piSessionMcpEntries,
} from '../src/pi-session-mcp.ts';
import registerDirijenSessionMcp from '../src/pi-session-mcp-extension.ts';
import { buildLaunchArgv } from '../src/pi-session-setup.ts';

const FAKE_PI = new URL('./harness/fake-pi.mjs', import.meta.url).pathname;
const SESSION_MCP = [
  {
    name: 'dirijen',
    transport: 'stdio' as const,
    command: 'dirijen',
    args: ['mcp'],
    env: [{ name: 'DIRIJEN_TOKEN', value: 'synthetic-token' }],
  },
];

function recordingWrapper(logPath: string): string {
  return `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(logPath)}, JSON.stringify({
  argv: process.argv.slice(2),
  sessionMcp: process.env[${JSON.stringify(PI_SESSION_MCP_ENV)}] ?? null,
}));
await import(${JSON.stringify(FAKE_PI)});
`;
}

test('pi session MCP — launch adds the session MCP extension only when specs are present', () => {
  const adapter = createPiAdapter();
  assert.equal(adapter.capabilities.mcp, true);

  const base = buildLaunchArgv(['pi', '--mode', 'rpc'], {
    sessionId: 'ses-pi-mcp-argv',
    cwd: '/workspace/app',
  });
  const withMcp = buildLaunchArgv(['pi', '--mode', 'rpc'], {
    sessionId: 'ses-pi-mcp-argv',
    cwd: '/workspace/app',
    mcpServers: SESSION_MCP,
  });
  assert.deepEqual(base, ['pi', '--mode', 'rpc']);
  assert.deepEqual(withMcp, ['pi', '--mode', 'rpc', '--extension', PI_SESSION_MCP_EXTENSION_PATH]);
});

test('pi session MCP — specs map to in-memory extension registrations and skip unsupported entries', () => {
  assert.deepEqual(piSessionMcpEntries(SESSION_MCP), [
    {
      name: 'dirijen',
      config: {
        command: 'dirijen',
        args: ['mcp'],
        env: { DIRIJEN_TOKEN: 'synthetic-token' },
        exposure: 'direct',
      },
    },
  ]);
  assert.deepEqual(
    piSessionMcpEntries([
      { name: 'docs', transport: 'http', url: 'https://docs.example.com/mcp' },
      { name: 'legacy', transport: 'sse', url: 'https://legacy.example.com/sse' },
      { name: 'missing-command', transport: 'stdio' },
      { name: '', transport: 'stdio', command: 'nope' },
    ]),
    [
      {
        name: 'docs',
        config: { type: 'streamable-http', url: 'https://docs.example.com/mcp', exposure: 'direct' },
      },
    ],
  );
});

test('pi session MCP extension — registers env entries in memory and stays fail-open', () => {
  const previous = process.env[PI_SESSION_MCP_ENV];
  try {
    const calls: Array<{ name: string; config: Record<string, unknown> }> = [];
    const entries = piSessionMcpEntries(SESSION_MCP);
    process.env[PI_SESSION_MCP_ENV] = JSON.stringify(entries);
    registerDirijenSessionMcp({
      registerMcpServer: (name, config) => {
        calls.push({ name, config });
      },
    });
    assert.deepEqual(calls, entries);

    // Older/missing Pi API, malformed JSON, and invalid entries are ignored.
    const untouched: string[] = [];
    process.env[PI_SESSION_MCP_ENV] = '{not-json';
    registerDirijenSessionMcp({ registerMcpServer: (name) => untouched.push(name) });
    process.env[PI_SESSION_MCP_ENV] = JSON.stringify([
      { name: '', config: {} },
      { name: 'x', config: [] },
    ]);
    registerDirijenSessionMcp({ registerMcpServer: (name) => untouched.push(name) });
    registerDirijenSessionMcp({});
    assert.deepEqual(untouched, []);
  } finally {
    if (previous === undefined) delete process.env[PI_SESSION_MCP_ENV];
    else process.env[PI_SESSION_MCP_ENV] = previous;
  }
});

test('pi session MCP — launch carries session MCP via extension and leaves user/project config untouched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-session-mcp-'));
  const home = join(dir, 'home');
  const agentDir = join(home, '.pi', 'agent');
  const sessionsDir = join(agentDir, 'sessions');
  const work = join(dir, 'workspace');
  const userMcpPath = join(agentDir, 'mcp.json');
  const projectMcpPath = join(work, '.pi', 'mcp.json');
  const userMcp = JSON.stringify({ mcpServers: { userdocs: { url: 'https://docs.example.com/mcp' } } });
  const projectMcp = JSON.stringify({
    mcpServers: { projectdocs: { url: 'https://project.example.com/mcp' } },
  });
  const argvLog = join(dir, 'argv.json');
  const wrapper = join(dir, 'record-pi.mjs');
  try {
    await mkdir(agentDir, { recursive: true });
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(join(work, '.pi'), { recursive: true });
    await writeFile(userMcpPath, userMcp);
    await writeFile(projectMcpPath, projectMcp);
    await writeFile(wrapper, recordingWrapper(argvLog));

    const env = {
      HOME: home,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: sessionsDir,
    };
    const adapter = createPiAdapter({ argv: [process.execPath, wrapper, '--mode', 'rpc'] });
    assert.equal(adapter.capabilities.mcp, true);

    const direct = await adapter.openSession?.({
      sessionId: 'ses-pi-direct-mcp',
      cwd: work,
      env,
      mcpServers: SESSION_MCP,
    });
    assert.ok(direct);
    await direct.bootstrap?.();
    await direct.close();
    const directLaunch = JSON.parse(await readFile(argvLog, 'utf8')) as {
      argv: string[];
      sessionMcp: string | null;
    };
    assert.deepEqual(directLaunch.argv, ['--mode', 'rpc', '--extension', PI_SESSION_MCP_EXTENSION_PATH]);
    assert.deepEqual(JSON.parse(directLaunch.sessionMcp ?? 'null'), piSessionMcpEntries(SESSION_MCP));
    assert.equal(await readFile(userMcpPath, 'utf8'), userMcp);
    assert.equal(await readFile(projectMcpPath, 'utf8'), projectMcp);

    // Runtime host-injected MCP reaches Pi through the extension launch path.
    const d = await createDirijen({
      stateDir: join(dir, 'state'),
      adapters: [adapter],
      env,
      sessionMcpServers: () => SESSION_MCP,
    });
    try {
      const session = await d.sessions.create({ adapterId: 'pi', cwd: work });
      const turn = await d.sessions.prompt(session.id, 'hello');
      assert.equal(turn.stopReason, 'end_turn');
      const status = await d.sessions.mcpServers(session.id);
      const host = status.find((entry) => entry.name === 'dirijen');
      assert.ok(host, 'Pi receives the host-injected dirijen MCP status');
      assert.equal(host.source, 'session');
      assert.equal(host.scope, 'host');
      const launch = JSON.parse(await readFile(argvLog, 'utf8')) as {
        argv: string[];
        sessionMcp: string | null;
      };
      assert.deepEqual(launch.argv, ['--mode', 'rpc', '--extension', PI_SESSION_MCP_EXTENSION_PATH]);
      assert.deepEqual(JSON.parse(launch.sessionMcp ?? 'null'), piSessionMcpEntries(SESSION_MCP));
    } finally {
      await d.close();
    }

    assert.equal(await readFile(userMcpPath, 'utf8'), userMcp);
    assert.equal(await readFile(projectMcpPath, 'utf8'), projectMcp);
    assert.equal(userMcp.includes('synthetic-token'), false);
    assert.equal(projectMcp.includes('synthetic-token'), false);
    assert.deepEqual((await readdir(agentDir)).sort(), ['mcp.json', 'sessions']);
    assert.deepEqual((await readdir(join(work, '.pi'))).sort(), ['mcp.json']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
