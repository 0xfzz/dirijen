/**
 * Configuration options for coordination state paths, workspace layout, recipes
 * deadlines, and primitive buffer/size caps.
 */
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { STATE_DIR_ENV_KEY, WORKSPACE_DIR_NAME } from '@dirijen/platform/config';
import {
  DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
  DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
  DEFAULT_RECIPE_TIMEOUTS,
} from '@dirijen/platform/timeouts';
import {
  AGENT_ENV_KEYS,
  BUILTIN_CATALOG_TIERS,
  COORD_BRANCH_PREFIX,
  COORD_READONLY_BRANCH_PREFIX,
  coordHostPaths,
  coordSocketPath,
  createCoordService,
  createStateStore,
  DEFAULT_ATTENTION_DETAIL_MAX_CHARS,
  DEFAULT_ATTENTION_RESOLVED_LOOKBACK,
  DEFAULT_EVENT_PRUNE_INTERVAL,
  DEFAULT_MAX_NAME_ATTEMPTS,
  DEFAULT_MAX_WAKE_BUFFER_ITEMS,
  DEFAULT_PING_TIMEOUT_MS,
  DEFAULT_SEEDED_SKILL_REL,
  DEFAULT_WAKE_DEBOUNCE_MS,
  DEFAULT_WATCH_LIMITS,
  DEFAULT_WORKSPACE_CONFIG,
  type GitRunner,
  type Participant,
  type ParticipantId,
  RECIPE_DEFAULT_TIMEOUTS,
  type RecipePorts,
  resolveRecipeDeadline,
  resolveWatchLimits,
  resolveWorkspaceConfig,
  runWorkflow,
} from '../src/index.ts';

test('coordination consumes platform state-root and env-contract constants', () => {
  assert.equal(AGENT_ENV_KEYS.stateDir, STATE_DIR_ENV_KEY);
  assert.equal(AGENT_ENV_KEYS.stateDir, 'DIRIJEN_STATE_DIR');
  const workspaceTier = BUILTIN_CATALOG_TIERS.find((tier) => tier.id === 'workspace');
  assert.ok(workspaceTier);
  assert.deepEqual(workspaceTier.storage, {
    kind: 'file',
    root: 'cwd',
    segments: [WORKSPACE_DIR_NAME, 'agent-catalog.json'],
  });
  assert.equal(DEFAULT_WORKSPACE_CONFIG.metadataDir, WORKSPACE_DIR_NAME);
  assert.equal(COORD_BRANCH_PREFIX, 'dirijen/coord');
  assert.equal(COORD_READONLY_BRANCH_PREFIX, 'dirijen/readonly');
  assert.equal(DEFAULT_SEEDED_SKILL_REL, '.agents/skills/dirijen-agent/SKILL.md');
  assert.equal(DEFAULT_MAX_NAME_ATTEMPTS, 1000);
});

test('workspace config defaults match platform timeout policy and merge overrides', async () => {
  const defaults = resolveWorkspaceConfig();
  assert.equal(defaults.gitTimeoutMs, DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS);
  assert.equal(defaults.gitMaxOutputBytes, DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES);
  assert.equal(defaults.metadataDir, WORKSPACE_DIR_NAME);
  const custom = resolveWorkspaceConfig({
    branchPrefix: 'custom/ws',
    readonlyBranchPrefix: 'custom/ro',
    metadataDir: '.custom',
    worktreeSubdir: 'trees',
    stagingSubdir: 'stage',
    seededSkillRel: null,
    gitTimeoutMs: 12_345,
    gitMaxOutputBytes: 999,
    maxSlugAttempts: 5,
    gitIdentity: { name: 'Bot', email: 'bot@example.com', gpgSign: true },
  });
  assert.equal(custom.branchPrefix, 'custom/ws');
  assert.equal(custom.readonlyBranchPrefix, 'custom/ro');
  assert.equal(custom.metadataDir, '.custom');
  assert.equal(custom.seededSkillRel, null);
  assert.equal(custom.gitTimeoutMs, 12_345);
  assert.equal(custom.gitMaxOutputBytes, 999);
  assert.equal(custom.maxSlugAttempts, 5);
  assert.equal(custom.gitIdentity.name, 'Bot');
  assert.equal(custom.gitIdentity.gpgSign, true);

  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const calls: string[] = [];
  const fs: import('../src/io-ports.ts').CoordinationFsPort = {
    existsSync: (path) => files.has(path) || dirs.has(path),
    readFileSync: (path) => files.get(path) ?? '',
    writeFileSync: (path, data) => void files.set(path, data),
    mkdirSync: (path) => void dirs.add(path),
    copyFileSync: (_source, destination) => void files.set(destination, 'skill'),
    rmSync: (path) => void files.delete(path),
    chmodSync: () => {},
    renameSync: (from, to) => {
      const value = files.get(from);
      files.delete(from);
      if (value !== undefined) files.set(to, value);
    },
    unlinkSync: (path) => void files.delete(path),
    readJsonFileSync: (path) => JSON.parse(files.get(path) ?? 'null'),
    writeJsonAtomic: async (path, value) => {
      files.set(path, JSON.stringify(value));
    },
  };
  const gitCalls: string[] = [];
  const git: GitRunner = {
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
    fs,
    git,
    workspaceConfig: {
      branchPrefix: 'custom/ws',
      metadataDir: '.custom',
      seededSkillRel: null,
      gitTimeoutMs: 12_345,
      gitMaxOutputBytes: 999,
    },
  });
  try {
    const lease = await service.workspace.create({
      rootCwd: '/workspace/repo',
      participantId: 'p_custom' as ParticipantId,
      rootId: 'root_ws' as ParticipantId,
      slug: 'worker',
    });
    assert.equal(lease.worktreePath, '/workspace/repo/.custom/worktrees/root_ws/worker');
    assert.equal(lease.branch, 'custom/ws/root_ws/worker');
    assert.ok(gitCalls.some((call) => call.includes('worktree add -b custom/ws/root_ws/worker')));
    assert.ok(files.get('/workspace/repo/.git/info/exclude')?.includes('.custom/'));
    assert.ok(!dirs.has('/workspace/repo/.custom/worktrees/root_ws/.agents'));
    void calls;
  } finally {
    await service.close();
  }
});

test('recipe defaults come from platform policy and accept deadline/clock overrides', async () => {
  assert.deepEqual(RECIPE_DEFAULT_TIMEOUTS, DEFAULT_RECIPE_TIMEOUTS);
  let clock = 1_000;
  const now = () => clock;
  const byTimeout = resolveRecipeDeadline(now, { timeoutMs: 250 }, 5_000);
  assert.equal(byTimeout.startedAt, 1_000);
  assert.equal(byTimeout.deadlineAt, 1_250);
  assert.equal(byTimeout.remainingMs(), 250);
  clock = 500;
  const byDeadline = resolveRecipeDeadline(now, { deadlineAt: 900 }, 5_000);
  assert.equal(byDeadline.deadlineAt, 900);
  assert.equal(byDeadline.expired(), false);
  clock = 950;
  assert.equal(byDeadline.expired(), true);

  const spawned = new Map<string, { state: Participant['state'] }>();
  const canceled: string[] = [];
  let waitCalls = 0;
  let journalHead = 0;
  const ports = {
    runs: {
      async create() {
        journalHead += 0;
        return {
          id: 'run_1' as ParticipantId,
          originSessionId: null,
          cwd: '/work',
          kind: 'workflow',
          title: 'wf',
          state: 'active',
          deadlineAt: null,
          createdAt: 1,
          updatedAt: 1,
        };
      },
      async close() {
        return {} as never;
      },
      get: async () => null,
      list: async () => [],
      update: async () => ({}) as never,
    },
    participants: {
      async spawn(input: { rootId?: string; role?: string; name?: string }) {
        const id = `p_${spawned.size + 1}`;
        spawned.set(id, { state: 'running' });
        return {
          id: id as ParticipantId,
          address: `agent:${id}` as Participant['address'],
          rootId: (input.rootId ?? 'run_1') as ParticipantId,
          parentId: (input.rootId ?? 'run_1') as ParticipantId,
          depth: 1,
          role: input.role ?? 'step',
          name: input.name ?? id,
          sessionId: `s_${id}`,
          adapterId: 'a1',
          model: 'm1',
          cwd: '/work',
          state: 'running',
          turnCount: 0,
          createdAt: 1,
          updatedAt: 1,
        };
      },
      async get(id: ParticipantId) {
        const state = spawned.get(id)?.state ?? 'cancelled';
        return {
          id,
          address: `agent:${id}` as Participant['address'],
          rootId: 'run_1' as ParticipantId,
          parentId: 'run_1' as ParticipantId,
          depth: 1,
          role: 'A',
          name: 'A',
          sessionId: `s_${id}`,
          adapterId: 'a1',
          model: 'm1',
          cwd: '/work',
          state,
          turnCount: 0,
          createdAt: 1,
          updatedAt: 1,
        };
      },
      async list() {
        return [];
      },
      async prompt() {},
      async cancel(id: ParticipantId, reason?: string) {
        canceled.push(`${id}:${reason ?? ''}`);
        const entry = spawned.get(id);
        if (entry) entry.state = 'cancelled';
      },
      async attach() {
        return null as never;
      },
      async resolve() {
        return null;
      },
      async close() {},
    },
    catalog: {
      async list() {
        return [];
      },
      async get() {
        return null;
      },
      async recommend() {
        return {} as never;
      },
      async resolveSpawnTarget() {
        return {} as never;
      },
      async upsert() {
        return {} as never;
      },
      async remove() {
        return false;
      },
      async discoverAdapterModels() {
        return [];
      },
    },
    mailbox: {
      async send() {
        return {} as never;
      },
      async reply() {
        return {} as never;
      },
      async get() {
        return null;
      },
      async inbox() {
        return [];
      },
      async ack() {
        return 0;
      },
      async waitForMessage() {
        return null;
      },
      async expire() {},
    },
    journal: {
      async head() {
        return journalHead;
      },
      async append(input: Record<string, unknown>) {
        journalHead += 1;
        return { seq: journalHead, ...input } as never;
      },
      async read() {
        return { headSeq: journalHead, events: [], truncated: false } as never;
      },
      async wait() {
        return { settled: false, headSeq: journalHead, events: [], truncated: false } as never;
      },
      subscribe() {
        return () => {};
      },
    },
    wait: {
      async wait() {
        waitCalls += 1;
        return { settled: false, headSeq: journalHead, events: [], truncated: false };
      },
    },
  } as RecipePorts;
  await assert.rejects(
    runWorkflow(ports, {
      cwd: '/work',
      workflowId: 'wf1',
      steps: [
        {
          id: 'A',
          role: 'A',
          buildBrief: () => 'brief',
        },
      ],
      now: () => 1_000,
      deadlineAt: 900,
    }),
    /timed out/,
  );
  assert.equal(waitCalls, 0, 'already-expired deadline fails before waiting');
  assert.equal(canceled.length, 1);
});

test('coordination caps expose named defaults and option overrides', async () => {
  assert.equal(DEFAULT_WAKE_DEBOUNCE_MS, 500);
  assert.equal(DEFAULT_MAX_WAKE_BUFFER_ITEMS, 1000);
  assert.equal(DEFAULT_PING_TIMEOUT_MS, 500);
  assert.equal(DEFAULT_ATTENTION_DETAIL_MAX_CHARS, 1000);
  assert.equal(DEFAULT_ATTENTION_RESOLVED_LOOKBACK, 200);
  assert.equal(DEFAULT_EVENT_PRUNE_INTERVAL, 1000);
  assert.equal(DEFAULT_WATCH_LIMITS.textBufferMaxChars, 4000);
  assert.equal(DEFAULT_WATCH_LIMITS.attentionLookbackLimit, 200);
  assert.equal(resolveWatchLimits({ textBufferMaxChars: 10 }).textBufferMaxChars, 10);
  assert.equal(resolveWatchLimits({ limits: { lagReconcileDelayMs: 0 } }).lagReconcileDelayMs, 0);

  const longState = `/workspace/${'long-'.repeat(30)}state`;
  const proc = {
    platform: 'linux' as const,
    pid: 1,
    tmpdir: () => '/tmp',
    getuid: () => 7,
    kill: () => {},
    randomUUID: () => 'id',
  };
  const socket = coordSocketPath(longState, proc, { maxSocketPathBytes: 10, hashLength: 4 });
  const name = socket.split('/').pop() ?? '';
  assert.match(name, /^coord-[0-9a-f]{4}\.sock$/);
  assert.equal(coordHostPaths(longState, proc).descriptor, join(resolve(longState), 'coord-host.json'));

  const entries = new Map<string, { key: string; value: unknown; version: number }>();
  const store = {
    getStateEntry: (_rootId: ParticipantId, key: string) => entries.get(key) ?? null,
    countStateEntriesByRoot: () => entries.size,
    putStateEntry: (input: { key: string; value: unknown }) => {
      const next = { key: input.key, value: input.value, version: 1 };
      entries.set(input.key, next);
      return { status: 'ok' as const, entry: next };
    },
    transaction: <T>(fn: () => T): T => fn(),
  };
  const state = createStateStore({
    store: store as never,
    journal: { append: async () => ({}) } as never,
    now: () => 1,
    maxKeyLength: 4,
    maxValueBytes: 8,
    maxEntriesPerRoot: 1,
  });
  await assert.rejects(() => state.put('run' as ParticipantId, 'toolong', 1), /1\.\.4/);
  await assert.rejects(() => state.put('run' as ParticipantId, 'ok', '123456789'), /exceeds 8 bytes/);
  await state.put('run' as ParticipantId, 'k1', 1);
  await assert.rejects(() => state.put('run' as ParticipantId, 'k2', 2), /max state entries \(1\)/);
});
