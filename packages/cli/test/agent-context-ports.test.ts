/**
 * Agent CLI commands over a fully injected fake `CliContext`: no real child
 * processes, timers, env/cwd mutation, socket, or coordination host.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type CoordClient,
  type CoordClientOptions,
  CoordError,
  type CoordHostDescriptor,
} from '@dirijen/coordination';
import { stateDirFor } from '../src/cli/agent/helpers.ts';
import { dispatchAgentCommand } from '../src/cli/agent.ts';
import { parseArgs } from '../src/cli/args.ts';
import type { CliContext, DaemonSpawnRequest } from '../src/cli/commands.ts';
import { fakeCliPorts } from './fake-cli-ports.ts';

interface RecordedCall {
  readonly method: string;
  readonly params: Record<string, unknown> | undefined;
}

const descriptor: CoordHostDescriptor = {
  version: 1,
  pid: 4242,
  mode: 'daemon',
  transport: 'unix',
  endpoint: '/tmp/coord.sock',
  startedAt: 1_700_000_000_000,
};

function fakeClient(
  calls: RecordedCall[],
  respond: (method: string, params?: Record<string, unknown>) => unknown = () => ({}),
): CoordClient {
  return {
    async call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      return respond(method, params) as T;
    },
  };
}

function agentContext(
  argv: readonly string[],
  portOverrides: Parameters<typeof fakeCliPorts>[0] = {},
  contextOverrides: Partial<CliContext> = {},
): {
  ctx: CliContext;
  out: string[];
  stderr: string[];
  exitCodes: number[];
} {
  const out: string[] = [];
  const stderr: string[] = [];
  const exitCodes: number[] = [];
  const ctx: CliContext = {
    ...fakeCliPorts({
      out: (line) => out.push(line),
      stderr: (text) => stderr.push(text),
      setExitCode: (code) => exitCodes.push(code),
      ...portOverrides,
    }),
    args: parseArgs(argv),
    withRuntime: async () => {},
    ...contextOverrides,
  };
  return { ctx, out, stderr, exitCodes };
}

test('stateDirFor resolves flag, env, and home defaults against ctx cwd/home', () => {
  const flagCtx = agentContext(['agent', '--state-dir', 'rel/state', 'events'], {
    cwd: '/workspace',
    env: { DIRIJEN_STATE_DIR: '/env-state' },
    homeDir: '/home/user',
  }).ctx;
  assert.equal(stateDirFor(flagCtx), '/workspace/rel/state');

  const envCtx = agentContext(['agent', 'events'], {
    cwd: '/workspace',
    env: { DIRIJEN_STATE_DIR: 'env-state' },
    homeDir: '/home/user',
  }).ctx;
  assert.equal(stateDirFor(envCtx), '/workspace/env-state');

  const homeCtx = agentContext(['agent', 'events'], {
    cwd: '/workspace',
    env: { DIRIJEN_STATE_DIR: '   ' },
    homeDir: '/home/user',
  }).ctx;
  assert.equal(stateDirFor(homeCtx), '/home/user/.dirijen');
});

test('clientFor resolves DIRIJEN_AGENT_ENDPOINT/TOKEN through ctx ports without spawning', async () => {
  const calls: RecordedCall[] = [];
  const factoryCalls: CoordClientOptions[] = [];
  let spawned = 0;
  let pinged = 0;
  const { ctx, out, exitCodes } = agentContext(['agent', 'events', '--json'], {
    env: {
      DIRIJEN_AGENT_ENDPOINT: ' tcp://broker.example:9000 ',
      DIRIJEN_AGENT_TOKEN: ' scoped-token ',
    },
    coordClientFactory: (options) => {
      factoryCalls.push(options);
      return fakeClient(calls, () => ({ events: [] }));
    },
    spawnDaemon: () => {
      spawned += 1;
    },
    coordHost: {
      readDescriptor: () => descriptor,
      readToken: () => 'unused',
      ping: async () => {
        pinged += 1;
        return true;
      },
      isPidAlive: () => true,
    },
  });
  await dispatchAgentCommand(ctx);
  assert.deepEqual(factoryCalls, [
    { endpoint: 'tcp://broker.example:9000', transport: 'tcp', token: 'scoped-token' },
  ]);
  assert.equal(spawned, 0);
  assert.equal(pinged, 0);
  assert.deepEqual(exitCodes, []);
  assert.deepEqual(out, [JSON.stringify({ events: [] }, null, 2)]);
});

test('endpoint without token maps to UNAUTHORISED (exit 4) without calling the factory', async () => {
  let factoryCalled = false;
  const { ctx, stderr, exitCodes } = agentContext(['agent', 'events'], {
    env: { DIRIJEN_AGENT_ENDPOINT: '/tmp/broker.sock' },
    coordClientFactory: () => {
      factoryCalled = true;
      return fakeClient([]);
    },
  });
  await dispatchAgentCommand(ctx);
  assert.equal(factoryCalled, false);
  assert.deepEqual(exitCodes, [4]);
  assert.deepEqual(stderr, ['dirijen: DIRIJEN_AGENT_ENDPOINT is set without DIRIJEN_AGENT_TOKEN\n']);
});

test('clientFor auto-starts the daemon, polls with ctx.sleep/ping, then uses descriptor auth', async () => {
  const calls: RecordedCall[] = [];
  const factoryCalls: CoordClientOptions[] = [];
  const spawns: DaemonSpawnRequest[] = [];
  const sleeps: number[] = [];
  const pings: Array<{ stateDir: string; timeoutMs: number }> = [];
  let pingCount = 0;
  const { ctx, out } = agentContext(
    ['agent', '--state-dir', '/state', '--adapter', './one.ts', '--adapter=./two.ts', 'events', '--json'],
    {
      cwd: '/workspace',
      env: { MARKER: 'inherited' },
      execPath: '/usr/local/bin/bun',
      entryPath: '/opt/dirijen/src/cli.ts',
      coordHost: {
        readDescriptor: () => descriptor,
        readToken: () => 'descriptor-token',
        ping: async (stateDir, timeoutMs) => {
          pings.push({ stateDir, timeoutMs });
          pingCount += 1;
          return pingCount >= 3;
        },
        isPidAlive: () => true,
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      spawnDaemon: (request) => {
        spawns.push(request);
      },
      coordClientFactory: (options) => {
        factoryCalls.push(options);
        return fakeClient(calls, () => ({ events: [] }));
      },
    },
  );
  await dispatchAgentCommand(ctx);
  assert.deepEqual(pings, [
    { stateDir: '/state', timeoutMs: 500 },
    { stateDir: '/state', timeoutMs: 300 },
    { stateDir: '/state', timeoutMs: 300 },
  ]);
  assert.deepEqual(sleeps, [30, 30]);
  assert.deepEqual(spawns, [
    {
      execPath: '/usr/local/bin/bun',
      argv: [
        '/opt/dirijen/src/cli.ts',
        'agent',
        '--state-dir',
        '/state',
        '--adapter',
        './one.ts',
        '--adapter',
        './two.ts',
        'daemon',
      ],
      cwd: '/workspace',
      env: { MARKER: 'inherited' },
    },
  ]);
  assert.deepEqual(factoryCalls, [
    { endpoint: '/tmp/coord.sock', transport: 'unix', token: 'descriptor-token' },
  ]);
  assert.equal(calls[0]?.method, 'events.read');
  assert.deepEqual(JSON.parse(out[0] ?? '{}'), { events: [] });
});

test('ensureCoordinatorHost rejects missing entry path and times out after 100 poll sleeps', async () => {
  let spawns = 0;
  const missingEntry = agentContext(['agent', 'events'], {
    coordHost: {
      readDescriptor: () => null,
      readToken: () => null,
      ping: async () => false,
      isPidAlive: () => false,
    },
    spawnDaemon: () => {
      spawns += 1;
    },
  });
  await assert.rejects(
    () => dispatchAgentCommand(missingEntry.ctx),
    /cannot auto-start coordination broker: CLI entry path is unknown/,
  );
  assert.equal(spawns, 0);

  const sleeps: number[] = [];
  const pings: number[] = [];
  let timeoutSpawns = 0;
  const timingOut = agentContext(['agent', 'events'], {
    entryPath: '/opt/dirijen/src/cli.ts',
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    spawnDaemon: () => {
      timeoutSpawns += 1;
    },
    coordHost: {
      readDescriptor: () => null,
      readToken: () => null,
      ping: async (_stateDir, timeoutMs) => {
        pings.push(timeoutMs);
        return false;
      },
      isPidAlive: () => false,
    },
  });
  await assert.rejects(
    () => dispatchAgentCommand(timingOut.ctx),
    /timed out waiting for the coordination broker to start/,
  );
  assert.equal(timeoutSpawns, 1);
  assert.equal(sleeps.length, 100);
  assert.ok(sleeps.every((ms) => ms === 30));
  assert.equal(pings.length, 101);
  assert.equal(pings[0], 500);
  assert.ok(pings.slice(1).every((timeoutMs) => timeoutMs === 300));
});

test('agent command timeouts and daemon polling honor env config with flag precedence', async () => {
  const calls: RecordedCall[] = [];
  const { ctx } = agentContext(['agent', 'wait'], {
    env: {
      DIRIJEN_AGENT_ENDPOINT: 'tcp://broker.example:9000',
      DIRIJEN_AGENT_TOKEN: 'tok',
      DIRIJEN_CLI_WAIT_TIMEOUT_SECONDS: '7',
    },
    coordClientFactory: () =>
      fakeClient(calls, () => ({
        settled: true,
        events: [],
      })),
  });
  await dispatchAgentCommand(ctx);
  assert.equal(calls[0]?.method, 'wait');
  assert.equal(calls[0]?.params?.['timeoutMs'], 7_000);

  const flagCalls: RecordedCall[] = [];
  const flagCtx = agentContext(['agent', 'wait', '--timeout', '3'], {
    env: {
      DIRIJEN_AGENT_ENDPOINT: 'tcp://broker.example:9000',
      DIRIJEN_AGENT_TOKEN: 'tok',
      DIRIJEN_CLI_WAIT_TIMEOUT_SECONDS: '7',
    },
    coordClientFactory: () =>
      fakeClient(flagCalls, () => ({
        settled: true,
        events: [],
      })),
  }).ctx;
  await dispatchAgentCommand(flagCtx);
  assert.equal(flagCalls[0]?.params?.['timeoutMs'], 3_000);

  const sleeps: number[] = [];
  const pings: number[] = [];
  const failing = agentContext(['agent', 'events'], {
    env: {
      DIRIJEN_CLI_DAEMON_READY_TIMEOUT_MS: '50',
      DIRIJEN_CLI_DAEMON_POLL_TIMEOUT_MS: '20',
      DIRIJEN_CLI_DAEMON_START_ATTEMPTS: '2',
      DIRIJEN_CLI_DAEMON_POLL_INTERVAL_MS: '5',
    },
    entryPath: '/opt/dirijen/src/cli.ts',
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    coordHost: {
      readDescriptor: () => null,
      readToken: () => null,
      ping: async (_stateDir, timeoutMs) => {
        pings.push(timeoutMs);
        return false;
      },
      isPidAlive: () => false,
    },
  });
  await assert.rejects(
    () => dispatchAgentCommand(failing.ctx),
    /timed out waiting for the coordination broker/,
  );
  assert.deepEqual(pings, [50, 20, 20]);
  assert.deepEqual(sleeps, [5, 5]);
});

test('missing local host token/descriptor maps to UNAUTHORISED (exit 4)', async () => {
  const { ctx, stderr, exitCodes } = agentContext(['agent', 'events'], {
    coordHost: {
      readDescriptor: () => descriptor,
      readToken: () => null,
      ping: async () => true,
      isPidAlive: () => true,
    },
  });
  await dispatchAgentCommand(ctx);
  assert.deepEqual(exitCodes, [4]);
  assert.deepEqual(stderr, [
    'dirijen: no coordination host is running Run `dirijen agent daemon` or start dirijen-web.\n',
  ]);
});

test('spawn uses ctx.readStdin, ctx.cwd, and ctx.env for parent session detection', async () => {
  const calls: RecordedCall[] = [];
  const parent = {
    id: 'part_1',
    address: 'part_1',
    adapterId: 'adapter-a',
    model: 'm1',
    costTier: 'standard',
    state: 'running',
    rootId: 'root_1',
  };
  const client = fakeClient(calls, (method) =>
    method === 'participants.spawn' ? parent : (undefined as never),
  );
  const { ctx, out } = agentContext(
    ['agent', 'spawn', '--profile', 'p1', '--role', 'worker', '--task-stdin', '--json'],
    {
      cwd: '/workspace/project',
      env: {
        DIRIJEN_AGENT_ENDPOINT: 'tcp://broker:1',
        DIRIJEN_AGENT_TOKEN: 'tok',
        DIRIJEN_SESSION_ID: 'parent-session',
      },
      readStdin: () => 'brief from stdin',
      coordClientFactory: () => client,
    },
  );
  await dispatchAgentCommand(ctx);
  assert.equal(calls[0]?.method, 'participants.spawn');
  assert.equal(calls[0]?.params?.['brief'], 'brief from stdin');
  assert.equal(calls[0]?.params?.['cwd'], '/workspace/project');
  assert.equal(calls[0]?.params?.['parentSessionId'], 'parent-session');
  assert.equal(JSON.parse(out[0] ?? '{}').id, 'part_1');

  const childCalls: RecordedCall[] = [];
  const child = agentContext(['agent', 'attach', 'ses_1', '--role', 'worker', '--cwd', '/explicit'], {
    cwd: '/workspace/project',
    env: {
      DIRIJEN_AGENT_ENDPOINT: 'tcp://broker:1',
      DIRIJEN_AGENT_TOKEN: 'tok',
      DIRIJEN_AGENT_PARENT: '1',
      DIRIJEN_SESSION_ID: 'ignored',
    },
    coordClientFactory: () =>
      fakeClient(childCalls, () => ({
        id: 'part_2',
        rootId: 'root_2',
        address: 'part_2',
      })),
  });
  await dispatchAgentCommand(child.ctx);
  assert.equal(childCalls[0]?.params?.['cwd'], '/explicit');
  assert.equal('parentSessionId' in (childCalls[0]?.params ?? {}), false);
});

test('agent run create defaults cwd to ctx.cwd', async () => {
  const calls: RecordedCall[] = [];
  const { ctx } = agentContext(['agent', 'run', 'create', '--json'], {
    cwd: '/workspace/project',
    env: { DIRIJEN_AGENT_ENDPOINT: 'tcp://broker:1', DIRIJEN_AGENT_TOKEN: 'tok' },
    coordClientFactory: () =>
      fakeClient(calls, () => ({
        id: 'run_1',
        cwd: '/workspace/project',
        state: 'active',
      })),
  });
  await dispatchAgentCommand(ctx);
  assert.equal(calls[0]?.method, 'runs.create');
  assert.equal(calls[0]?.params?.['cwd'], '/workspace/project');
});

test('daemon status/stop uses ctx.coordHost and ctx.killProcess', async () => {
  const none = agentContext(['agent', '--state-dir', '/state', 'daemon', '--status'], {});
  await dispatchAgentCommand(none.ctx);
  assert.deepEqual(none.out, ['no coordination host']);

  const noneJson = agentContext(['agent', '--state-dir', '/state', 'daemon', '--status', '--json'], {});
  await dispatchAgentCommand(noneJson.ctx);
  assert.deepEqual(JSON.parse(noneJson.out[0] ?? 'null'), null);

  const kills: Array<{ pid: number; signal: string | undefined }> = [];
  const status = agentContext(['agent', '--state-dir', '/state', 'daemon', '--status'], {
    coordHost: {
      readDescriptor: () => descriptor,
      readToken: () => 'tok',
      ping: async () => true,
      isPidAlive: () => true,
    },
  });
  await dispatchAgentCommand(status.ctx);
  assert.equal(status.out[0], '4242 daemon unix /tmp/coord.sock started=2023-11-14T22:13:20.000Z');

  const stop = agentContext(['agent', '--state-dir', '/state', 'daemon', '--stop', '--json'], {
    coordHost: {
      readDescriptor: () => descriptor,
      readToken: () => 'tok',
      ping: async () => true,
      isPidAlive: () => true,
    },
    killProcess: (pid, signal) => {
      kills.push({ pid, signal });
    },
  });
  await dispatchAgentCommand(stop.ctx);
  assert.deepEqual(kills, [{ pid: 4242, signal: 'SIGTERM' }]);
  assert.deepEqual(JSON.parse(stop.out[0] ?? '{}'), { stopped: true, pid: 4242 });

  const dead = agentContext(['agent', '--state-dir', '/state', 'daemon', '--stop'], {
    coordHost: {
      readDescriptor: () => descriptor,
      readToken: () => 'tok',
      ping: async () => true,
      isPidAlive: () => false,
    },
    killProcess: () => {
      throw new Error('must not kill a dead host');
    },
  });
  await dispatchAgentCommand(dead.ctx);
  assert.deepEqual(dead.out, ['no coordination host']);

  // A live PID that neither carries a recorded identity nor answers may be anything.
  const stranger = agentContext(['agent', '--state-dir', '/state', 'daemon', '--stop'], {
    coordHost: {
      readDescriptor: () => descriptor,
      readToken: () => 'tok',
      ping: async () => false,
      isPidAlive: () => true,
    },
    killProcess: () => {
      throw new Error('must not signal an unverified process');
    },
  });
  await dispatchAgentCommand(stranger.ctx);
  assert.deepEqual(stranger.out, ['not stopping pid 4242: it does not answer as a coordination host']);
});

test('daemon start delegates the host lifecycle to ctx.startCoordDaemon and waits for shutdown', async () => {
  const requests: Array<{
    stateDir: string;
    idleTtlSeconds: number;
    adapters: readonly unknown[];
    cwd: string;
    onIdle: () => void;
  }> = [];
  let closed = 0;
  const { ctx, out } = agentContext(
    ['agent', '--state-dir', '/state', 'daemon', '--idle-ttl', '5'],
    {
      cwd: '/workspace',
      waitForShutdownSignal: async () => {},
      startCoordDaemon: async (request) => {
        requests.push(request);
        return {
          descriptor,
          close: async () => {
            closed += 1;
          },
        };
      },
    },
    { wrappers: { adapters: [] } },
  );
  await dispatchAgentCommand(ctx);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.stateDir, '/state');
  assert.equal(requests[0]?.idleTtlSeconds, 5);
  assert.deepEqual(requests[0]?.adapters, []);
  assert.equal(requests[0]?.cwd, '/workspace');
  assert.equal(typeof requests[0]?.onIdle, 'function');
  assert.deepEqual(out, ['listening /tmp/coord.sock pid=4242']);
  assert.equal(closed, 1);

  const idleClosed = { value: 0 };
  const idle = agentContext(
    ['agent', '--state-dir', '/state', 'daemon'],
    {
      waitForShutdownSignal: () => new Promise<void>(() => {}),
      startCoordDaemon: async (request) => {
        assert.equal(request.idleTtlSeconds, 300);
        request.onIdle();
        return {
          descriptor,
          close: async () => {
            idleClosed.value += 1;
          },
        };
      },
    },
    { wrappers: { adapters: [] } },
  );
  await dispatchAgentCommand(idle.ctx);
  assert.equal(idleClosed.value, 1);

  const fromEnv = agentContext(
    ['agent', '--state-dir', '/state', 'daemon'],
    {
      env: { DIRIJEN_CLI_DAEMON_IDLE_TTL_SECONDS: '12' },
      waitForShutdownSignal: async () => {},
      startCoordDaemon: async (request) => {
        assert.equal(request.idleTtlSeconds, 12);
        return { descriptor, close: async () => {} };
      },
    },
    { wrappers: { adapters: [] } },
  );
  await dispatchAgentCommand(fromEnv.ctx);

  const flagWins = agentContext(
    ['agent', '--state-dir', '/state', 'daemon', '--idle-ttl', '5'],
    {
      env: { DIRIJEN_CLI_DAEMON_IDLE_TTL_SECONDS: '12' },
      waitForShutdownSignal: async () => {},
      startCoordDaemon: async (request) => {
        assert.equal(request.idleTtlSeconds, 5);
        return { descriptor, close: async () => {} };
      },
    },
    { wrappers: { adapters: [] } },
  );
  await dispatchAgentCommand(flagWins.ctx);
});

test('agent guide reads role/participant state from ctx.env', async () => {
  const coordinator = agentContext(['agent', 'guide'], { env: {} });
  await dispatchAgentCommand(coordinator.ctx);
  assert.match(coordinator.out[0] ?? '', /^role: coordinator$/);

  const participant = agentContext(['agent', 'guide'], {
    env: { DIRIJEN_AGENT_PARENT: 'coord_1' },
  });
  await dispatchAgentCommand(participant.ctx);
  assert.match(participant.out[0] ?? '', /^role: participant$/);
});

test('agent commands map timeouts and CoordError classes to ctx exit codes', async () => {
  const agentEnv = { DIRIJEN_AGENT_ENDPOINT: 'tcp://broker:1', DIRIJEN_AGENT_TOKEN: 'tok' };
  const wait = agentContext(['agent', 'wait'], {
    env: agentEnv,
    coordClientFactory: () => fakeClient([], () => ({ settled: false, events: [] })),
  });
  await dispatchAgentCommand(wait.ctx);
  assert.deepEqual(wait.exitCodes, [3]);
  assert.deepEqual(wait.out, ['timeout']);

  const ask = agentContext(['agent', 'ask', 'why?'], {
    env: agentEnv,
    coordClientFactory: () =>
      fakeClient([], (method) => (method === 'messages.send' ? { id: 'msg_1' } : null)),
  });
  await dispatchAgentCommand(ask.ctx);
  assert.deepEqual(ask.exitCodes, [3]);

  const invalidState = agentContext(['agent', 'state', 'put', 'k', '--value', '{bad'], {
    env: agentEnv,
    coordClientFactory: () => fakeClient([], () => ({})),
  });
  await dispatchAgentCommand(invalidState.ctx);
  assert.deepEqual(invalidState.exitCodes, [2]);
  assert.match(invalidState.stderr[0] ?? '', /^dirijen: .*invalid JSON/);

  const conflict = agentContext(['agent', 'state', 'get', 'k'], {
    env: agentEnv,
    coordClientFactory: () => ({
      async call<T = unknown>(): Promise<T> {
        throw new CoordError('VERSION_CONFLICT', 'stale version');
      },
    }),
  });
  await dispatchAgentCommand(conflict.ctx);
  assert.deepEqual(conflict.exitCodes, [5]);
  assert.deepEqual(conflict.stderr, ['dirijen: stale version\n']);
});

test('daemon startup flags reach the host, and what it approved is shown', async () => {
  const requests: Array<{ skipIntegrationHooks?: boolean; trustLocalCode?: boolean }> = [];
  const started = agentContext(
    ['agent', '--state-dir', '/state', 'daemon', '--skip-integration-hooks', '--trust-local-code'],
    {
      waitForShutdownSignal: async () => {},
      startCoordDaemon: async (request) => {
        requests.push(request);
        return { descriptor, notice: 'approved worktree config', close: async () => {} };
      },
    },
    { wrappers: { adapters: [] } },
  );
  await dispatchAgentCommand(started.ctx);
  assert.equal(requests[0]?.skipIntegrationHooks, true);
  assert.equal(requests[0]?.trustLocalCode, true);
  assert.match(started.stderr.join(''), /approved worktree config/);
});
