/**
 * DIRECT — exercises the pure thread logic modules
 * `packages/web/src/client/thread/{running-tasks,thread-starters,split-candidates,pane-swipe-intent}.ts`,
 * `packages/web/src/client/thread/new-session/last-target.ts` and
 * `packages/web/src/client/thread/controls/{archive,capability,compaction-note,model-filter,control-props}.ts`.
 *
 * State: `lastCase` selects one of 22 thread-logic scenarios; `caseHolds`
 * records the evaluated result in the action (async scenarios await inside the
 * action).
 * Actions: `checkThreadLogicCase`.
 * Bounds: literal message/block/session/model/adapter fixtures, fixed swipe
 * sample sequences (2..3 samples), 6 fake storage payloads, two model
 * lists, all ten gated capability flags, all nine session states, two archive
 * mutations.
 * Properties: `threadLogicCasesHold` — running background tasks select only
 * running task blocks, dedupe by task id with the last occurrence winning and
 * move it to the end, preserve oldest-first first-seen order and carry
 * title/kind/startedAt; elapsed formatting clamps negatives, pads seconds and
 * switches at minute/hour boundaries; starter ranking floats the diff starter
 * first only when dirty, localizes its title/count/plural and honors limits;
 * split candidates exclude open/archived sessions, order dirijen over native,
 * named over unnamed, updatedAt desc and map origin/title/state/adapter;
 * swipe mode storage defaults to bar, accepts bare/object values, rejects
 * malformed/unknown and round-trips saved modes; swipe intent rejects
 * cancelled/short/slow/vertical/diagonal/reversed/edge gestures and fires
 * prev/next only when the matching boundary allows, using configured
 * overrides; archive toggle flips `archived`, sends the new flag, returns the
 * mapped note and propagates refusals; capability gating distinguishes
 * refuses-when-false from needs-true flags, waiting when adapter missing, steer
 * on session.longLived and idle on working/starting; compaction notes map
 * success tokens, failed reason, unknown and no-result cases to the right tone;
 * model filtering tokenizes camelCase/punctuation, ranks exact/prefix/partial/
 * joined/contiguous matches while preserving input order on ties and returning
 * all models for empty/punctuation-only queries; last-target storage
 * round-trips workspaceId/cwd and filters malformed/array/non-string values.
 * Exclusions: React controls/dialogs, touch DOM event handling in
 * `use-pane-swipe.ts`, browser localStorage implementation, model list UI
 * rendering, server session archive endpoint.
 */
import type { AdapterInfo, Block, Message, Model, Session } from '@dirijen/web-sdk';
import type { KeyValueStorage } from '@dirijen/web-sdk/client';
import { toggleSessionArchive } from '../src/client/thread/controls/archive.ts';
import {
  availability,
  firstReason,
  type GatedFlag,
  idleAvailability,
  steerAvailability,
} from '../src/client/thread/controls/capability.ts';
import { compactionNote } from '../src/client/thread/controls/compaction-note.ts';
import type { ControlProps } from '../src/client/thread/controls/control-props.ts';
import {
  filterModels,
  matchesModelQuery,
  modelDisplayName,
} from '../src/client/thread/controls/model-filter.ts';
import { readLastTarget, saveLastTarget } from '../src/client/thread/new-session/last-target.ts';
import {
  DEFAULT_PANE_SWIPE_MODE,
  isPaneSwipeMode,
  loadPaneSwipeMode,
  PANE_SWIPE_STORAGE_KEY,
  resolvePaneSwipeIntent,
  type SwipeSample,
  savePaneSwipeMode,
} from '../src/client/thread/pane-swipe-intent.ts';
import { formatElapsed, runningBackgroundTasks } from '../src/client/thread/running-tasks.ts';
import { buildSplitCandidates } from '../src/client/thread/split-candidates.ts';
import { rankThreadStarters, STARTER_PROMPTS } from '../src/client/thread/thread-starters.ts';

type CaseId =
  | 'running_tasks'
  | 'format_elapsed'
  | 'starters_ranking'
  | 'split_candidates'
  | 'swipe_storage'
  | 'swipe_rejects'
  | 'swipe_edges_and_boundaries'
  | 'swipe_fires'
  | 'swipe_overrides'
  | 'archive_toggle'
  | 'archive_refusal'
  | 'capability_refuses_when_false'
  | 'capability_needs_true'
  | 'capability_waiting_and_steer'
  | 'capability_idle_and_first_reason'
  | 'compaction_notes'
  | 'model_filter_ranking'
  | 'model_filter_edges'
  | 'model_display'
  | 'last_target_storage'
  | 'last_target_filters'
  | 'control_props_shape';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const message = (id: string, at: number, blocks: Block[]): Message =>
  ({ id, sessionId: 's1', seq: 0, at, role: 'assistant', blocks }) as unknown as Message;

const session = (id: string, overrides?: Partial<Session>): Session =>
  ({
    id,
    adapterId: 'a1',
    cwd: '/w',
    state: 'idle',
    updatedAt: 1,
    ...overrides,
  }) as unknown as Session;

const adapter = (overrides?: {
  name?: string;
  capabilities?: Record<string, unknown>;
  longLived?: boolean;
}): AdapterInfo =>
  ({
    id: 'a1',
    name: overrides?.name ?? 'Harness',
    capabilities: overrides?.capabilities ?? {},
    session: { longLived: overrides?.longLived ?? false },
  }) as unknown as AdapterInfo;

const memoryStorage = (initial?: Record<string, string>): KeyValueStorage => {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
};

const sample = (x: number, y: number, time: number): SwipeSample => ({ x, y, time });

const samples = (list: ReadonlyArray<[number, number, number]>): SwipeSample[] =>
  list.map(([x, y, time]) => sample(x, y, time));

const baseConfig = {
  containerWidth: 390,
  viewportWidth: 390,
  canPrev: true,
  canNext: true,
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'running_tasks') {
    const tasks = runningBackgroundTasks([
      message('m1', 1000, [
        { type: 'task', taskId: 'sh1', title: 'one', kind: 'shell', status: 'running' },
        { type: 'task', taskId: 'sh2', kind: 'shell', status: 'ok' },
      ] as Block[]),
      message('m2', 2000, [
        { type: 'text', text: 'x' },
        { type: 'task', taskId: 'sh3', kind: 'shell', status: 'running' },
      ] as Block[]),
      message('m3', 3000, [
        { type: 'task', taskId: 'sh1', title: 'one', kind: 'shell', status: 'running' },
      ] as Block[]),
    ]);
    return (
      runningBackgroundTasks([]).length === 0 &&
      tasks.length === 2 &&
      tasks[0]?.taskId === 'sh3' &&
      tasks[0]?.messageId === 'm2' &&
      tasks[0]?.startedAt === 2000 &&
      tasks[0]?.title === undefined &&
      tasks[1]?.taskId === 'sh1' &&
      tasks[1]?.messageId === 'm3' &&
      tasks[1]?.title === 'one' &&
      tasks[1]?.kind === 'shell' &&
      tasks[1]?.startedAt === 3000
    );
  }
  if (id === 'format_elapsed') {
    return (
      formatElapsed(0) === '0s' &&
      formatElapsed(-5000) === '0s' &&
      formatElapsed(999) === '0s' &&
      formatElapsed(45000) === '45s' &&
      formatElapsed(60000) === '1m 00s' &&
      formatElapsed(125000) === '2m 05s' &&
      formatElapsed(3_600_000) === '1h 00m' &&
      formatElapsed(3_720_000) === '1h 02m'
    );
  }
  if (id === 'starters_ranking') {
    const clean = rankThreadStarters({ dirtyCount: 0 });
    const one = rankThreadStarters({ dirtyCount: 1 });
    const many = rankThreadStarters({ dirtyCount: 3 });
    const limited = rankThreadStarters({ dirtyCount: 2 }, 2);
    return (
      STARTER_PROMPTS.length === 4 &&
      clean.length === 4 &&
      clean[0]?.id === 'explore' &&
      clean[1]?.title === 'Review local changes' &&
      one.length === 4 &&
      one[0]?.id === 'diff' &&
      one[0]?.title === 'Review 1 uncommitted change' &&
      many[0]?.id === 'diff' &&
      many[0]?.title === 'Review 3 uncommitted changes' &&
      limited.length === 2 &&
      limited[0]?.id === 'diff' &&
      limited[1]?.id === 'explore' &&
      rankThreadStarters().length === 4 &&
      rankThreadStarters({ dirtyCount: -1 })[0]?.id === 'explore'
    );
  }
  if (id === 'split_candidates') {
    const sessions = [
      session('nativeNamed', { adopted: true, title: 'Native Named', titleSource: 'user', updatedAt: 100 }),
      session('dirUnnamedNew', { updatedAt: 50 }),
      session('archivedSession', { archived: true, updatedAt: 999 }),
      session('openSession', { updatedAt: 999 }),
      session('dirNamedOld', { title: 'Named Old', titleSource: 'user', updatedAt: 10 }),
      session('dirNamedNew', { title: 'Named New', titleSource: 'user', updatedAt: 20 }),
      session('nativeUnnamed', { adopted: true, updatedAt: 500 }),
      session('dirBlankNamed', { title: '   ', titleSource: 'user', updatedAt: 60 }),
    ];
    const candidates = buildSplitCandidates(sessions, new Set(['openSession']));
    return (
      candidates.map((entry) => entry.id).join(',') ===
        'dirNamedNew,dirNamedOld,dirBlankNamed,dirUnnamedNew,nativeNamed,nativeUnnamed' &&
      candidates.find((entry) => entry.id === 'dirNamedNew')?.origin === 'dirijen' &&
      candidates.find((entry) => entry.id === 'nativeNamed')?.origin === 'native' &&
      candidates.find((entry) => entry.id === 'dirNamedNew')?.title === 'Named New' &&
      candidates.find((entry) => entry.id === 'dirUnnamedNew')?.title === 'Untitled conversation' &&
      buildSplitCandidates(sessions, new Set()).some((entry) => entry.id === 'openSession') &&
      buildSplitCandidates(sessions, new Set()).every((entry) => entry.id !== 'archivedSession')
    );
  }
  if (id === 'swipe_storage') {
    const storage = memoryStorage();
    const initial = loadPaneSwipeMode(storage);
    savePaneSwipeMode('anywhere', storage);
    const saved = loadPaneSwipeMode(storage);
    const raw = storage.getItem(PANE_SWIPE_STORAGE_KEY);
    const legacy = memoryStorage({ [PANE_SWIPE_STORAGE_KEY]: JSON.stringify({ mode: 'off' }) });
    const bare = memoryStorage({ [PANE_SWIPE_STORAGE_KEY]: JSON.stringify('anywhere') });
    const malformed = memoryStorage({ [PANE_SWIPE_STORAGE_KEY]: '{bad' });
    const unknown = memoryStorage({ [PANE_SWIPE_STORAGE_KEY]: JSON.stringify({ mode: 'bogus' }) });
    return (
      DEFAULT_PANE_SWIPE_MODE === 'bar' &&
      initial === 'bar' &&
      saved === 'anywhere' &&
      raw !== null &&
      JSON.parse(raw)['version'] === 1 &&
      JSON.parse(raw)['mode'] === 'anywhere' &&
      loadPaneSwipeMode(legacy) === 'off' &&
      loadPaneSwipeMode(bare) === 'anywhere' &&
      loadPaneSwipeMode(malformed) === 'bar' &&
      loadPaneSwipeMode(unknown) === 'bar' &&
      isPaneSwipeMode('off') &&
      isPaneSwipeMode('bar') &&
      isPaneSwipeMode('anywhere') &&
      !isPaneSwipeMode('auto') &&
      !isPaneSwipeMode(null)
    );
  }
  if (id === 'swipe_rejects') {
    return (
      resolvePaneSwipeIntent([], baseConfig) === null &&
      resolvePaneSwipeIntent([sample(100, 100, 0)], baseConfig) === null &&
      resolvePaneSwipeIntent(
        samples([
          [180, 200, 0],
          [185, 240, 60],
          [280, 310, 180],
        ]),
        baseConfig,
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [100, 200, 0],
          [150, 225, 80],
          [220, 265, 160],
        ]),
        baseConfig,
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [120, 200, 0],
          [165, 202, 200],
        ]),
        baseConfig,
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [100, 200, 0],
          [240, 202, 900],
        ]),
        baseConfig,
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [100, 200, 0],
          [240, 202, 80],
          [150, 204, 180],
        ]),
        baseConfig,
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [240, 200, 0],
          [120, 204, 180],
        ]),
        { ...baseConfig, cancelled: true },
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [100, 200, 0],
          [100, 200, 100],
        ]),
        baseConfig,
      ) === null
    );
  }
  if (id === 'swipe_edges_and_boundaries') {
    return (
      resolvePaneSwipeIntent(
        samples([
          [16, 300, 0],
          [180, 302, 160],
        ]),
        baseConfig,
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [374, 300, 0],
          [180, 302, 160],
        ]),
        baseConfig,
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [24, 300, 0],
          [200, 302, 160],
        ]),
        baseConfig,
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [25, 300, 0],
          [200, 302, 160],
        ]),
        { ...baseConfig, canPrev: false },
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [25, 300, 0],
          [200, 302, 160],
        ]),
        { ...baseConfig, canNext: false },
      ) === 'prev' &&
      resolvePaneSwipeIntent(
        samples([
          [260, 200, 0],
          [220, 201, 60],
          [140, 204, 200],
        ]),
        baseConfig,
      ) === 'next'
    );
  }
  if (id === 'swipe_fires') {
    return (
      resolvePaneSwipeIntent(
        samples([
          [260, 200, 0],
          [220, 201, 60],
          [140, 204, 200],
        ]),
        baseConfig,
      ) === 'next' &&
      resolvePaneSwipeIntent(
        samples([
          [260, 200, 0],
          [220, 201, 60],
          [140, 204, 200],
        ]),
        { ...baseConfig, canNext: false },
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [120, 200, 0],
          [175, 202, 60],
        ]),
        baseConfig,
      ) === 'prev' &&
      resolvePaneSwipeIntent(
        samples([
          [120, 200, 0],
          [175, 202, 60],
        ]),
        { ...baseConfig, canPrev: false },
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [300, 200, 0],
          [100, 204, 100],
        ]),
        { ...baseConfig, maxDurationMs: 50 },
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [300, 200, 0],
          [100, 204, 100],
        ]),
        { ...baseConfig, maxDurationMs: 100 },
      ) === 'next' &&
      resolvePaneSwipeIntent(
        samples([
          [300, 200, 0],
          [100, 204, 100],
        ]),
        { ...baseConfig, edgeGuardPx: 390 - 300 },
      ) === null
    );
  }
  if (id === 'swipe_overrides') {
    const forward = samples([
      [100, 200, 0],
      [230, 202, 100],
    ]);
    return (
      resolvePaneSwipeIntent(forward, { ...baseConfig, minDistancePx: 72 }) === 'prev' &&
      resolvePaneSwipeIntent(forward, { ...baseConfig, minDistancePx: 200, minVelocityDistancePx: 200 }) ===
        null &&
      resolvePaneSwipeIntent(
        samples([
          [100, 200, 0],
          [280, 202, 100],
        ]),
        { ...baseConfig, minDistancePx: 500, minVelocityDistancePx: 40, velocityThresholdPxPerMs: 0.1 },
      ) === 'prev' &&
      resolvePaneSwipeIntent(
        samples([
          [100, 200, 0],
          [280, 202, 100],
        ]),
        { ...baseConfig, minDistancePx: 500, minVelocityDistancePx: 40, velocityThresholdPxPerMs: 10 },
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [100, 100, 0],
          [180, 130, 100],
        ]),
        { ...baseConfig, maxVerticalSlope: 5 },
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [100, 100, 0],
          [200, 100, 100],
        ]),
        {
          ...baseConfig,
          containerWidth: 1000,
          viewportWidth: 0,
          minDistanceRatio: 0.2,
          velocityThresholdPxPerMs: 5,
        },
      ) === null &&
      resolvePaneSwipeIntent(
        samples([
          [50, 100, 0],
          [250, 100, 100],
        ]),
        {
          ...baseConfig,
          containerWidth: 1000,
          viewportWidth: 0,
          minDistanceRatio: 0.2,
          velocityThresholdPxPerMs: 5,
        },
      ) === 'prev' &&
      resolvePaneSwipeIntent(
        samples([
          [250, 100, 0],
          [50, 100, 100],
        ]),
        { ...baseConfig, axisLockPx: 500 },
      ) === 'next' &&
      resolvePaneSwipeIntent(
        samples([
          [250, 100, 0],
          [50, 100, 100],
        ]),
        {
          ...baseConfig,
          axisLockPx: 500,
          containerWidth: 0,
          viewportWidth: 0,
          minDistanceRatio: 0,
          minDistancePx: 500,
          minVelocityDistancePx: 500,
          velocityThresholdPxPerMs: 5,
        },
      ) === null
    );
  }
  if (id === 'archive_toggle') {
    const calls: Array<{ id: string; body: unknown }> = [];
    const client = {
      archive: async (id: string, body?: { archived?: boolean }) => {
        calls.push({ id, body });
        return { ...session(id), archived: body?.archived === true };
      },
    };
    const active = await toggleSessionArchive(client, session('s1', { archived: false }));
    const archived = await toggleSessionArchive(client, session('s1', { archived: true }));
    const missing = await toggleSessionArchive(client, session('s2'));
    return (
      active.archived === true &&
      active.note === 'Archived — history kept.' &&
      archived.archived === false &&
      archived.note === 'Restored to the active list.' &&
      missing.archived === true &&
      calls[0]?.id === 's1' &&
      calls[0]?.body != null &&
      (calls[0]?.body as { archived?: boolean } | undefined)?.archived === true &&
      (calls[1]?.body as { archived?: boolean } | undefined)?.archived === false
    );
  }
  if (id === 'archive_refusal') {
    const client = {
      archive: async () => {
        throw new Error('refused');
      },
    };
    let refused = false;
    try {
      await toggleSessionArchive(client, session('s1'));
    } catch {
      refused = true;
    }
    return refused;
  }
  if (id === 'capability_refuses_when_false') {
    const flags: readonly GatedFlag[] = ['fork', 'modes', 'selectModel', 'effort'];
    const omitted = adapter({ capabilities: {} });
    const explicitFalse = adapter({
      capabilities: { fork: false, modes: false, selectModel: false, effort: false },
    });
    const explicitTrue = adapter({
      capabilities: { fork: true, modes: true, selectModel: true, effort: true },
    });
    for (const flag of flags) {
      if (!availability(omitted, flag).available) return false;
      const denied = availability(explicitFalse, flag);
      if (denied.available || denied.reason === null || !denied.reason.includes('= false')) return false;
      if (!availability(explicitTrue, flag).available) return false;
    }
    return availability(explicitFalse, 'fork').reason?.includes('Harness') === true;
  }
  if (id === 'capability_needs_true') {
    const flags: readonly GatedFlag[] = [
      'images',
      'compact',
      'rollback',
      'config',
      'shell',
      'tasks',
      'commands',
    ];
    const omitted = adapter({ capabilities: {} });
    const explicitFalse = adapter({
      capabilities: {
        images: false,
        compact: false,
        rollback: false,
        config: false,
        shell: false,
        tasks: false,
        commands: false,
      },
    });
    const explicitTrue = adapter({
      capabilities: {
        images: true,
        compact: true,
        rollback: true,
        config: true,
        shell: true,
        tasks: true,
        commands: true,
      },
    });
    for (const flag of flags) {
      const missing = availability(omitted, flag);
      if (missing.available || missing.reason === null || !missing.reason.includes('does not declare')) {
        return false;
      }
      if (availability(explicitFalse, flag).available) return false;
      if (!availability(explicitTrue, flag).available) return false;
    }
    return (
      availability(omitted, 'compact').reason?.includes('capabilities.compact') === true &&
      availability(omitted, 'shell').reason?.includes('run a shell command') === true
    );
  }
  if (id === 'capability_waiting_and_steer') {
    const waiting = availability(undefined, 'fork');
    const waitingSteer = steerAvailability(undefined);
    const longLived = adapter({ longLived: true });
    const perTurn = adapter({ name: 'PerTurn', longLived: false });
    const steerLong = steerAvailability(longLived);
    const steerPerTurn = steerAvailability(perTurn);
    return (
      waiting.available === false &&
      waiting.reason === 'Reading what this harness declares…' &&
      waitingSteer.available === false &&
      waitingSteer.reason === waiting.reason &&
      steerLong.available === true &&
      steerLong.reason === null &&
      steerPerTurn.available === false &&
      steerPerTurn.reason?.includes('PerTurn') === true &&
      steerPerTurn.reason?.includes('session.longLived is false') === true &&
      idleAvailability('idle').available &&
      idleAvailability('blocked').available &&
      idleAvailability('done').available &&
      !idleAvailability('working').available &&
      idleAvailability('working').reason?.includes('A turn is running') === true &&
      !idleAvailability('starting').available &&
      !idleAvailability('starting').available &&
      firstReason(idleAvailability('idle'), idleAvailability('working'))?.includes('A turn is running') ===
        true &&
      firstReason(idleAvailability('idle'), idleAvailability('blocked')) === null
    );
  }
  if (id === 'capability_idle_and_first_reason') {
    return (
      idleAvailability('idle').available &&
      idleAvailability('blocked').available &&
      idleAvailability('done').available &&
      !idleAvailability('working').available &&
      idleAvailability('working').reason?.includes('A turn is running') === true &&
      !idleAvailability('starting').available &&
      firstReason(idleAvailability('idle'), idleAvailability('working'))?.includes('A turn is running') ===
        true &&
      firstReason(idleAvailability('idle'), idleAvailability('blocked')) === null &&
      firstReason(idleAvailability('idle'), idleAvailability('done')) === null
    );
  }
  if (id === 'compaction_notes') {
    const success = compactionNote({
      status: 'success',
      tokensBefore: 64000,
      tokensAfter: 18000,
    } as never);
    const successNoTokens = compactionNote({ status: 'success' } as never);
    const failedReason = compactionNote({
      status: 'failed',
      message: '  nothing to compact  ',
    } as never);
    const failedEmpty = compactionNote({ status: 'failed', message: '  ' } as never);
    const failedMissing = compactionNote({ status: 'failed' } as never);
    const unknown = compactionNote({ status: 'unknown' } as never);
    return (
      success.note === 'Context compacted · 64k → 18k.' &&
      success.variant === 'success' &&
      successNoTokens.note === 'Context compacted.' &&
      failedReason.note === 'Compaction failed: nothing to compact' &&
      failedReason.variant === 'destructive' &&
      failedEmpty.note === 'Compaction failed.' &&
      failedMissing.note === 'Compaction failed.' &&
      unknown.note === 'Compaction finished, but the harness reported no result.' &&
      unknown.variant === 'warning'
    );
  }
  if (id === 'model_filter_ranking') {
    const models = [
      { id: 'vendor/model-x', name: 'Model X' },
      { id: 'other/foo', name: 'Deep Open' },
      { id: 'vendor/model-deep-open', name: 'Zed' },
      { id: 'xdeepy', name: 'Open deep' },
    ] as unknown as Model[];
    return (
      filterModels(models, 'deep open')
        .map((model) => model.id)
        .join(',') === 'other/foo,vendor/model-deep-open,xdeepy' &&
      filterModels(models, 'MODEL')
        .map((model) => model.id)
        .join(',') === 'vendor/model-x,vendor/model-deep-open' &&
      filterModels(models, 'modelx')
        .map((model) => model.id)
        .join(',') === 'vendor/model-x' &&
      filterModels(models, 'vx').length === 0 &&
      matchesModelQuery('vendor/model-x', 'model x') &&
      matchesModelQuery('vendor/model-deep-open', 'model deep') &&
      matchesModelQuery('vendor/model-deep-open', 'dee') &&
      !matchesModelQuery('vendor/model-deep-open', 'vmo') &&
      !matchesModelQuery('vendor/model-x', 'vx') &&
      !matchesModelQuery('vendor/model-x', 'nomatch')
    );
  }
  if (id === 'model_filter_edges') {
    const models = [
      { id: 'a/b', name: 'Alpha' },
      { id: 'c/d', name: 'Beta' },
    ] as unknown as Model[];
    const copy = filterModels(models, '');
    const punctuation = filterModels(models, '!!!');
    return (
      copy.length === 2 &&
      copy[0]?.id === 'a/b' &&
      copy[1]?.id === 'c/d' &&
      copy !== models &&
      punctuation.length === 2 &&
      filterModels([], 'anything').length === 0 &&
      filterModels(models, '  alpha  ')[0]?.id === 'a/b' &&
      filterModels(models, 'beta')[0]?.id === 'c/d'
    );
  }
  if (id === 'model_display') {
    const models = [{ id: 'vendor/model-x', name: 'Model X' }, { id: 'other/foo' }] as unknown as Model[];
    return (
      modelDisplayName(models, 'vendor/model-x') === 'Model X' &&
      modelDisplayName(models, 'other/foo') === 'other/foo' &&
      modelDisplayName(models, 'missing') === 'missing' &&
      modelDisplayName([], 'missing') === 'missing'
    );
  }
  if (id === 'last_target_storage') {
    const storage = memoryStorage();
    const empty = readLastTarget(storage);
    saveLastTarget('w1', '/work/a', storage);
    const roundtrip = readLastTarget(storage);
    const storedRaw = storage.getItem('dirijen:last-target');
    return (
      empty.workspaceId === undefined &&
      empty.cwd === undefined &&
      roundtrip.workspaceId === 'w1' &&
      roundtrip.cwd === '/work/a' &&
      storedRaw !== null &&
      JSON.parse(storedRaw)['workspaceId'] === 'w1' &&
      JSON.parse(storedRaw)['cwd'] === '/work/a'
    );
  }
  if (id === 'last_target_filters') {
    return (
      Object.keys(readLastTarget(memoryStorage({ 'dirijen:last-target': '{bad' }))).length === 0 &&
      Object.keys(readLastTarget(memoryStorage({ 'dirijen:last-target': '[]' }))).length === 0 &&
      Object.keys(readLastTarget(memoryStorage({ 'dirijen:last-target': 'null' }))).length === 0 &&
      Object.keys(readLastTarget(memoryStorage({ 'dirijen:last-target': '"str"' }))).length === 0 &&
      readLastTarget(
        memoryStorage({
          'dirijen:last-target': JSON.stringify({ workspaceId: 3, cwd: '/ok', extra: true }),
        }),
      ).workspaceId === undefined &&
      readLastTarget(
        memoryStorage({
          'dirijen:last-target': JSON.stringify({ workspaceId: 3, cwd: '/ok', extra: true }),
        }),
      ).cwd === '/ok' &&
      readLastTarget(
        memoryStorage({
          'dirijen:last-target': JSON.stringify({ workspaceId: 'w1', cwd: 4 }),
        }),
      ).cwd === undefined &&
      !(
        'extra' in
        readLastTarget(
          memoryStorage({ 'dirijen:last-target': JSON.stringify({ workspaceId: 'w', extra: true }) }),
        )
      )
    );
  }
  if (id === 'control_props_shape') {
    const props: ControlProps = {
      client: {} as ControlProps['client'],
      session: session('s1'),
      adapter: undefined,
    };
    return props.session.id === 's1' && props.adapter === undefined && 'client' in props;
  }
  return false;
};

export const checkThreadLogicCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const threadLogicCasesHold = () => lastCase === 'none' || caseHolds;
