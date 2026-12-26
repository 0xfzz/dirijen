import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  AGENT_ENV_KEYS,
  AGENT_ENV_PREFIX,
  buildAgentEnv,
  type CoordRun,
  coordHostPath,
  coordSocketPath,
  coordTokenPath,
  createCoordService,
  DEFAULT_COORD_CAPS,
  type GitRunner,
  isPidAlive,
  type Participant,
  type ParticipantId,
  type RecipePorts,
  readCoordHostDescriptor,
  readCoordToken,
  runCouncil,
  runOrchestrator,
  sanitizeChildEnv,
  WEB_ENV_PREFIX,
} from '../src/index.ts';
import { type CoordinationFsPort, defaultCoordinationFs, type HostProcessPort } from '../src/io-ports.ts';
import { createKeyedMutex } from '../src/lock/keyed-mutex.ts';
import { buildRootCoordinator, createRootCoordinator } from '../src/participant/coordinator.ts';
import {
  createRecipeDeadline,
  RECIPE_DEFAULT_TIMEOUTS,
  recipeNow,
  waitForRecipeEvent,
  waitWithinDeadline,
} from '../src/recipes/run-context.ts';

function makeMemoryFs(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const dirs = new Set<string>();
  const calls: string[] = [];
  const fs: CoordinationFsPort = {
    existsSync: (path) => {
      calls.push(`exists:${path}`);
      return files.has(path) || dirs.has(path);
    },
    readFileSync: (path) => {
      calls.push(`read:${path}`);
      const value = files.get(path);
      if (value === undefined) throw new Error(`ENOENT: ${path}`);
      return value;
    },
    writeFileSync: (path, data) => {
      calls.push(`write:${path}`);
      files.set(path, data);
    },
    mkdirSync: (path) => {
      calls.push(`mkdir:${path}`);
      dirs.add(path);
    },
    copyFileSync: (source, destination) => {
      calls.push(`copy:${source}->${destination}`);
      const value = files.get(source);
      if (value !== undefined) files.set(destination, value);
    },
    rmSync: (path) => {
      calls.push(`rm:${path}`);
      files.delete(path);
      dirs.delete(path);
    },
    chmodSync: (path) => {
      calls.push(`chmod:${path}`);
    },
    renameSync: (oldPath, newPath) => {
      calls.push(`rename:${oldPath}->${newPath}`);
      const value = files.get(oldPath);
      if (value !== undefined) {
        files.delete(oldPath);
        files.set(newPath, value);
      }
    },
    unlinkSync: (path) => {
      calls.push(`unlink:${path}`);
      files.delete(path);
    },
    readJsonFileSync: (path) => {
      calls.push(`readJson:${path}`);
      const value = files.get(path);
      if (value === undefined) throw new Error(`ENOENT: ${path}`);
      return JSON.parse(value);
    },
    writeJsonAtomic: async (path, value) => {
      calls.push(`writeJson:${path}`);
      files.set(path, JSON.stringify(value));
    },
  };
  return { fs, files, dirs, calls };
}

test('agent env contract: one builder + sanitizer whitelist, prefix stripping, and denylist parity', () => {
  assert.equal(WEB_ENV_PREFIX, 'DIRIJEN_WEB_');
  assert.equal(AGENT_ENV_PREFIX, 'DIRIJEN_AGENT_');
  const identity = {
    id: 'p1',
    rootId: 'root1',
    role: 'worker',
    parentId: 'parent1',
    depth: 2,
  };
  const full = buildAgentEnv({
    participant: identity,
    token: 'tok',
    endpoint: 'unix:///coord.sock',
    stateDir: '/state',
  });
  assert.deepEqual(full, {
    [AGENT_ENV_KEYS.id]: 'p1',
    [AGENT_ENV_KEYS.root]: 'root1',
    [AGENT_ENV_KEYS.role]: 'worker',
    [AGENT_ENV_KEYS.parent]: 'parent1',
    [AGENT_ENV_KEYS.depth]: '2',
    [AGENT_ENV_KEYS.token]: 'tok',
    [AGENT_ENV_KEYS.endpoint]: 'unix:///coord.sock',
    [AGENT_ENV_KEYS.stateDir]: '/state',
  });
  const whitelist = new Set<string>(Object.values(AGENT_ENV_KEYS));
  assert.ok(Object.keys(full).every((key) => whitelist.has(key)));
  const fallback = buildAgentEnv({
    participant: { ...identity, parentId: null },
    endpoint: '',
    stateDir: '',
  });
  assert.deepEqual(fallback, {
    [AGENT_ENV_KEYS.id]: 'p1',
    [AGENT_ENV_KEYS.root]: 'root1',
    [AGENT_ENV_KEYS.role]: 'worker',
    [AGENT_ENV_KEYS.depth]: '2',
  });

  const base = {
    PATH: '/base/bin',
    HOME: '/home/user',
    DIRIJEN_WEB_PASSWORD: 'secret',
    DIRIJEN_AGENT_TOKEN: 'leaked-parent-token',
    DIRIJEN_AGENT_STALE: 'stale',
    KEEP: 'yes',
  };
  const extra = {
    DIRIJEN_WEB_SESSION: 'secret-session',
    DIRIJEN_AGENT_TOKEN: 'extra-token',
    PATH: '/evil/bin',
    ld_preload: '/evil.so',
    SAFE_EXTRA: 'ok',
  };
  const child = sanitizeChildEnv(base, buildAgentEnv({ participant: identity, token: 'child-token' }), extra);
  assert.equal(child['PATH'], '/base/bin');
  assert.equal(child['KEEP'], 'yes');
  assert.equal(child['SAFE_EXTRA'], 'ok');
  assert.equal(child['DIRIJEN_WEB_PASSWORD'], undefined);
  assert.equal(child['DIRIJEN_WEB_SESSION'], undefined);
  assert.equal(child['DIRIJEN_AGENT_STALE'], undefined);
  assert.equal(child['ld_preload'], undefined);
  assert.equal(child[AGENT_ENV_KEYS.token], 'child-token');
  assert.equal(child[AGENT_ENV_KEYS.parent], 'parent1');
  const prefixStripped = Object.keys(child).filter(
    (key) => key.startsWith(WEB_ENV_PREFIX) || key.startsWith(AGENT_ENV_PREFIX),
  );
  assert.ok(prefixStripped.every((key) => whitelist.has(key)));

  const custom = sanitizeChildEnv(
    { REMOVE_ME: '1', KEEP: '2' },
    { CUSTOM_AGENT: 'x' },
    { DENIED: 'no', OK: 'yes' },
    { stripPrefixes: ['REMOVE_'], deniedExtraKeys: new Set(['DENIED']) },
  );
  assert.deepEqual(custom, { KEEP: '2', OK: 'yes', CUSTOM_AGENT: 'x' });
});

test('keyed mutex: serializes same key, runs different keys concurrently, survives rejection', async () => {
  const lock = createKeyedMutex<string>((key) => key.toUpperCase());
  const order: string[] = [];
  let releaseFirst!: () => void;
  const first = lock('a', async () => {
    order.push('a1-start');
    await new Promise<void>((resolveGate) => {
      releaseFirst = resolveGate;
    });
    order.push('a1-end');
    return 1;
  });
  const second = lock('a', async () => {
    order.push('a2');
    return 2;
  });
  const other = lock('b', async () => {
    order.push('b');
    return 3;
  });
  assert.equal(await other, 3);
  assert.deepEqual(order, ['a1-start', 'b']);
  releaseFirst();
  assert.equal(await first, 1);
  assert.equal(await second, 2);
  assert.deepEqual(order, ['a1-start', 'b', 'a1-end', 'a2']);

  const rejecting = createKeyedMutex();
  const failed = rejecting('k', async () => {
    throw new Error('boom');
  });
  const next = rejecting('k', async () => 'recovered');
  await assert.rejects(failed, /boom/);
  assert.equal(await next, 'recovered');
});

test('root coordinator factory: shared defaults, run creation, caps/autoSettle options, and idempotence', async () => {
  const service = createCoordService({ path: ':memory:' });
  try {
    const id = 'root_coord' as ParticipantId;
    const built = buildRootCoordinator({ id, cwd: '/workspace', createdAt: 100 });
    assert.deepEqual(built, {
      id,
      address: 'agent:root_coord',
      rootId: id,
      parentId: null,
      depth: 0,
      role: 'coordinator',
      sessionId: null,
      adapterId: null,
      model: null,
      cwd: '/workspace',
      state: 'running',
      turnCount: 0,
      createdAt: 100,
      updatedAt: 100,
    });

    const created = createRootCoordinator(service.store, {
      id,
      cwd: '/workspace',
      createdAt: 100,
      run: {},
    });
    assert.equal(created.participantCreated, true);
    assert.equal(created.runCreated, true);
    assert.deepEqual(created.participant, built);
    assert.deepEqual(service.store.getRun(id), {
      id,
      originSessionId: null,
      cwd: '/workspace',
      state: 'active',
      deadlineAt: null,
      createdAt: 100,
      updatedAt: 100,
    });

    const again = createRootCoordinator(service.store, {
      id,
      cwd: '/workspace',
      createdAt: 200,
      run: {},
    });
    assert.equal(again.participantCreated, false);
    assert.equal(again.runCreated, false);
    assert.equal(again.participant.createdAt, 100);

    const originId = 'root_origin' as ParticipantId;
    const origin = createRootCoordinator(service.store, {
      id: originId,
      cwd: '/repo',
      createdAt: 300,
      sessionId: 'origin_session',
      name: '  Origin Chat  ',
      state: 'running',
      caps: DEFAULT_COORD_CAPS,
      autoSettle: 'explicit_only',
      meta: { origin: true },
      run: {
        originSessionId: 'origin_session',
        kind: 'origin',
        title: 'Origin Chat',
      },
    });
    assert.equal(origin.participant.name, 'Origin Chat');
    assert.equal(origin.participant.sessionId, 'origin_session');
    assert.equal(origin.participant.caps, DEFAULT_COORD_CAPS);
    assert.equal(origin.participant.autoSettle, 'explicit_only');
    assert.deepEqual(origin.participant.meta, { origin: true });
    assert.deepEqual(service.store.getRun(originId), {
      id: originId,
      originSessionId: 'origin_session',
      cwd: '/repo',
      kind: 'origin',
      title: 'Origin Chat',
      state: 'active',
      deadlineAt: null,
      createdAt: 300,
      updatedAt: 300,
    });
  } finally {
    await service.close();
  }
});

test('recipe run context: injected clock drives run deadlines, thread ids, and wait deadlines', async () => {
  let now = 1_000;
  const deadline = createRecipeDeadline(() => now, 50);
  assert.equal(deadline.startedAt, 1_000);
  assert.equal(deadline.deadlineAt, 1_050);
  assert.equal(deadline.remainingMs(), 50);
  assert.equal(deadline.expired(), false);
  now = 1_049;
  assert.equal(deadline.remainingMs(), 1);
  now = 1_050;
  assert.equal(deadline.expired(), true);
  await assert.rejects(
    () => waitWithinDeadline(deadline, 'timed out', async () => ({ settled: true })),
    /timed out/,
  );
  now = 1_000;
  const waited = await waitWithinDeadline(deadline, 'timed out', async (remaining) => {
    assert.equal(remaining, 50);
    return { settled: true, value: 'ok' };
  });
  assert.equal(waited.value, 'ok');
  assert.equal(RECIPE_DEFAULT_TIMEOUTS.orchestrator, 5_000);
  assert.equal(RECIPE_DEFAULT_TIMEOUTS.workflow, 15_000);
  assert.equal(recipeNow({ now: () => 7 })(), 7);

  let createdInput: Record<string, unknown> | null = null;
  const closed: string[] = [];
  const orchestrationPorts = {
    runs: {
      create: async (input: Record<string, unknown>) => {
        createdInput = input;
        return { id: 'run_orch', state: 'active' } as CoordRun;
      },
      close: async (id: ParticipantId, state: string) => {
        closed.push(`${id}:${state}`);
        return { id, state } as CoordRun;
      },
    },
    participants: {
      list: async () => [],
    },
    catalog: {},
    mailbox: {},
    journal: { head: async () => 0 },
    wait: {},
  } as unknown as RecipePorts;
  const orchestrated = await runOrchestrator(orchestrationPorts, {
    cwd: '/workspace',
    tasks: [],
    timeoutMs: 250,
    now: () => 2_000,
  });
  assert.equal(orchestrated.rootId, 'run_orch');
  assert.deepEqual(createdInput, {
    cwd: '/workspace',
    kind: 'orchestrator',
    deadlineAt: 2_250,
  });
  assert.deepEqual(closed, ['run_orch:completed']);

  const councilPorts = {
    runs: {
      create: async () => ({ id: 'run_council', state: 'active' }) as CoordRun,
      close: async (id: ParticipantId, state: string) => ({ id, state }) as CoordRun,
    },
    participants: { list: async () => [] },
    catalog: {},
    mailbox: {},
    journal: { head: async () => 0 },
    wait: {},
  } as unknown as RecipePorts;
  const council = await runCouncil(councilPorts, {
    cwd: '/workspace',
    topic: 'clock',
    capabilities: [],
    peerCount: 0,
    rounds: 1,
    now: () => 12_345,
  });
  assert.equal(council.threadId, `council_${(12_345).toString(36)}`);
});

test('host and workspace services accept injected fs/process/git ports and preserve defaults', async () => {
  const memory = makeMemoryFs();
  const stateDir = '/workspace/state';
  const descriptorPath = coordHostPath(stateDir);
  const tokenPath = coordTokenPath(stateDir);
  memory.files.set(tokenPath, 'token-value\n');
  memory.files.set(
    descriptorPath,
    JSON.stringify({
      version: 1,
      pid: 4242,
      mode: 'web',
      transport: 'unix',
      endpoint: '/tmp/coord.sock',
      startedAt: 10,
    }),
  );
  assert.equal(readCoordToken(stateDir, memory.fs), 'token-value');
  assert.equal(readCoordHostDescriptor(stateDir, memory.fs)?.pid, 4242);
  assert.ok(memory.calls.some((call) => call.startsWith('exists:')));

  const killed: number[] = [];
  const proc: HostProcessPort = {
    platform: 'linux',
    pid: 4242,
    tmpdir: () => '/custom/tmp',
    getuid: () => 99,
    kill: (pid) => {
      killed.push(pid);
      if (pid === 999) throw new Error('ESRCH');
    },
    randomUUID: () => 'fixed-uuid',
  };
  assert.equal(isPidAlive(4242, proc), true);
  assert.equal(isPidAlive(999, proc), false);
  assert.equal(isPidAlive(0, proc), false);
  assert.equal(isPidAlive(Number.MAX_SAFE_INTEGER + 1, proc), false);
  assert.deepEqual(killed, [4242, 999]);
  const epermProc: HostProcessPort = {
    ...proc,
    kill: () => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    },
  };
  assert.equal(isPidAlive(4242, epermProc), true);
  const longStateDir = `/workspace/${'long-'.repeat(30)}state`;
  const longSocket = coordSocketPath(longStateDir, proc);
  assert.ok(longSocket.startsWith(join('/custom/tmp', 'dirijen-99', 'coord-')));
  assert.ok(longSocket.endsWith('.sock'));
  const windowsProc: HostProcessPort = { ...proc, platform: 'win32' };
  assert.equal(coordSocketPath(longStateDir, windowsProc), join(resolve(longStateDir), 'coord.sock'));

  const gitCalls: string[] = [];
  const fakeGit: GitRunner = {
    exec: async (cwd, args) => {
      gitCalls.push(`${cwd ?? ''}:${args.join(' ')}`);
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
        return { ok: true, exitCode: 0, stdout: '/workspace/repo\n', stderr: '', truncated: false };
      }
      if (args[0] === 'rev-parse' && args[1] === '--git-common-dir') {
        return { ok: true, exitCode: 0, stdout: '.git\n', stderr: '', truncated: false };
      }
      if (args[0] === 'rev-parse' && args[1] === '--verify') {
        return { ok: true, exitCode: 0, stdout: 'abcdef1234567890\n', stderr: '', truncated: false };
      }
      return { ok: true, exitCode: 0, stdout: '', stderr: '', truncated: false };
    },
  };
  const service = createCoordService({
    path: ':memory:',
    fs: memory.fs,
    git: fakeGit,
    cwd: '/injected/cwd',
    env: { PATH: '/base', DIRIJEN_WEB_SECRET: 'hide-me', KEEP: 'yes' },
  });
  try {
    const coordinator = await service.participants.attach({ role: 'coordinator' });
    assert.equal(coordinator.cwd, '/injected/cwd');

    const lease = await service.workspace.create({
      rootCwd: '/workspace/repo',
      participantId: 'p_ws' as ParticipantId,
      rootId: 'root_ws' as ParticipantId,
      slug: 'worker',
    });
    assert.equal(lease.worktreePath, '/workspace/repo/.ansambel/worktrees/root_ws/worker');
    assert.ok(gitCalls.some((call) => call.includes('worktree add -b dirijen/coord/root_ws/worker')));
    assert.ok(memory.files.get('/workspace/repo/.git/info/exclude')?.includes('.ansambel/'));
    assert.ok(memory.calls.some((call) => call.startsWith('mkdir:/workspace/repo/.ansambel')));

    await service.catalog.upsert(
      {
        id: 'profile-fs',
        title: 'FS Profile',
        adapterId: 'adapter-x',
        model: 'm',
        costTier: 'standard',
        capabilities: ['implement'],
        goodFor: 'fs test',
        priority: 1,
        enabled: true,
      },
      { scope: 'workspace', cwd: '/workspace/repo' },
    );
    assert.ok(memory.files.has('/workspace/repo/.ansambel/agent-catalog.json'));
    const listed = await service.catalog.list({ cwd: '/workspace/repo' });
    assert.equal(listed.find((entry) => entry.id === 'profile-fs')?.source, 'workspace');
  } finally {
    await service.close();
  }
  // Default adapter remains usable for callers that do not inject ports.
  assert.equal(typeof defaultCoordinationFs.existsSync('/'), 'boolean');
});

test('participant service injects base env and cwd into spawned children', async () => {
  const launches: Array<{ readonly env?: Record<string, string>; readonly cwd?: string }> = [];
  const fakeDirijen = {
    adapters: {
      list: async () => [
        {
          id: 'adapter-x',
          name: 'Adapter X',
          tier: 'T1',
          capabilities: { streaming: false, resume: false },
          attention: { structured: false },
          onNoAnswer: 'deny',
          auth: {
            allowed: ['none'],
            orchestratorConsumerOAuth: 'allowed',
            requiresUnmodifiedBinary: false,
          },
          models: { listable: false, selectable: false },
          probe: {
            installed: true,
            binary: 'adapter-x',
            version: '1.0.0',
            auth: { state: 'unknown' },
          },
        },
      ],
    },
    sessions: {
      create: async (input: { readonly env?: Record<string, string>; readonly cwd?: string }) => {
        launches.push(input);
        return { id: 'session_injected' };
      },
      prompt: async () => ({}),
      interrupt: async () => {},
      delete: async () => {},
      close: async () => {},
    },
    events: {
      subscribe: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => ({ done: true as const, value: undefined }),
        }),
      }),
    },
  };
  const service = createCoordService({
    path: ':memory:',
    dirijen: fakeDirijen as never,
    cwd: '/injected/cwd',
    env: { PATH: '/base/bin', DIRIJEN_WEB_PASSWORD: 'secret', HOST_MARKER: 'yes' },
  });
  try {
    const spawned: Participant = await service.participants.spawn({
      adapterId: 'adapter-x',
      model: 'model-x',
      maxCostTier: 'frontier',
      cwd: '/injected/cwd',
      role: 'worker',
      brief: 'Run one turn',
    });
    assert.equal(launches.length, 1);
    const env = launches[0]?.env ?? {};
    assert.equal(env['PATH'], '/base/bin');
    assert.equal(env['HOST_MARKER'], 'yes');
    assert.equal(env['DIRIJEN_WEB_PASSWORD'], undefined);
    assert.equal(env[AGENT_ENV_KEYS.id], spawned.id);
    assert.equal(env[AGENT_ENV_KEYS.root], spawned.rootId);
    assert.ok(env[AGENT_ENV_KEYS.token]?.startsWith('drj_agent_'));
    assert.equal(launches[0]?.cwd, '/injected/cwd');
  } finally {
    await service.close();
  }
});

test('recipe wait helper standardizes ask interrupt types and deadline budget', async () => {
  const service = createCoordService({ path: ':memory:' });
  try {
    const captured: { value: import('../src/types.ts').WaitInput | null } = { value: null };
    const rootId = 'p_root_wait' as ParticipantId;
    const ports: RecipePorts = {
      participants: service.participants,
      catalog: service.catalog,
      mailbox: service.mailbox,
      journal: service.journal,
      wait: {
        wait: async (input) => {
          captured.value = input;
          return { settled: true, headSeq: 1, events: [], truncated: false };
        },
      },
    };
    const deadline = createRecipeDeadline(() => 100, 50);
    const result = await waitForRecipeEvent(
      ports,
      deadline,
      'wait timed out',
      { afterSeq: 0, rootId, types: ['participant.settled'] },
      {},
    );
    assert.equal(result.settled, true);
    assert.equal(captured.value?.timeoutMs, 50);
    assert.equal(captured.value?.afterSeq, 0);
    assert.equal(captured.value?.rootId, rootId);
    assert.deepEqual(captured.value?.interruptTypes, ['message.question', 'attention.escalated']);
  } finally {
    await service.close();
  }
});
