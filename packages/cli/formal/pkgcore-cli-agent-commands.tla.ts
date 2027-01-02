/**
 * MODELED — mirrors the argument validation and Command -> CoordClient request
 * shaping rules of the `dirijen agent` command modules that depend on
 * `@dirijen/coordination` (whose root imports `node:crypto`) and runtime
 * loading, so TLA-ts cannot import them directly:
 *   `cli/agent/commands/catalog.ts`, `daemon.ts`, `events.ts`, `messages.ts`,
 *   `participants.ts`, `runs.ts`, `spawn.ts`, `state.ts`, plus the injected
 *   client-resolution and daemon-bootstrap plans in `cli/agent/helpers.ts`.
 * The pure flag/validation, endpoint-auth, local-descriptor, daemon-spawn and
 * channel address helpers are NOT mirrored: this model imports them directly
 * from `cli/parsing.ts`, `cli/agent/rules.ts` and `packages/coordination/src/address.ts`
 * (pure submodules that TLA-ts can load; the coordination barrel is blocked by
 * `node:crypto`).
 *
 * State: `lastCase` selects a scenario; `caseHolds` records its evaluation.
 * Bounds: fixed literal arg/flag/env fixtures, representative subcommands and
 * one fake participant/message/run per branch; no live coordination host.
 * No constraints or symmetry reductions.
 * Exclusions: real socket/daemon/process/FS I/O (`clientFor` effects,
 * `ensureCoordinatorHost` effects, `daemon` service lifecycle,
 * `loadReadOnlyAdapters`, `readFileSync(0)`), `coord` service behavior, exact
 * human output layout, `--wait` timing/timers, strict argv/per-command option
 * parsing (modeled in `args.tla.ts`), and error-text wording beyond
 * usage/error class checks. Injected cwd/env/clock/client/daemon ports are
 * modeled through the pure plan helpers; output formatting helpers are covered
 * directly in `pkgcore-cli-rules.tla.ts`.
 */

import { channelAddress } from '../../coordination/src/address.ts';
import {
  daemonSpawnArgv,
  isParticipantEnv,
  planDaemonBootstrap,
  planEnvClient,
  planLocalClient,
  splitListValues,
} from '../src/cli/agent/rules.ts';
import { CLI_DEFAULTS, CLI_ENV_KEYS, resolveCliTimeoutMs } from '../src/cli/config.ts';
import { parseCount, parseJsonObjectFlagValue } from '../src/cli/parsing.ts';

type CaseId =
  | 'agent_client_resolution'
  | 'daemon_bootstrap_plan'
  | 'catalog_validation'
  | 'catalog_dispatch'
  | 'daemon_status_stop'
  | 'events_wait_emit'
  | 'messages_send_ask'
  | 'messages_reply_inbox_channel'
  | 'participants_attach_cancel'
  | 'participants_progress_report'
  | 'participants_status_diff_integrate'
  | 'runs_dispatch'
  | 'spawn_validation'
  | 'spawn_request_caps'
  | 'state_crud'
  | 'state_cas';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

type FlagMap = Record<string, string | undefined>;

const nonNegativeInt = (raw: string | undefined, flag: string): number | undefined | 'error' => {
  try {
    return parseCount(flag, raw);
  } catch {
    return 'error';
  }
};

const parseJsonObject = (
  raw: string | undefined,
  flag: string,
): Record<string, unknown> | undefined | 'error' => {
  const parsed = parseJsonObjectFlagValue(raw, flag);
  if (parsed === undefined) return undefined;
  return parsed.ok ? parsed.value : 'error';
};

const listFlag = (values: readonly string[]): string[] | undefined => splitListValues(values);

const timeoutMs = (
  raw: string | undefined,
  fallbackSeconds: number,
  env: Record<string, string | undefined> = {},
  envKey?: string,
): number | 'error' => {
  try {
    return resolveCliTimeoutMs({
      ...(raw !== undefined ? { flagRaw: raw } : {}),
      env,
      fallbackSeconds,
      ...(envKey !== undefined ? { envKey } : {}),
    });
  } catch {
    return 'error';
  }
};

const participantEnv = (env: Record<string, string | undefined>): boolean => isParticipantEnv(env);

interface CatalogSetInput {
  profileId?: string;
  adapterId?: string;
  model?: string;
  goodFor?: string;
  costTier?: string;
  capabilities?: string[];
  disable?: boolean;
  scope?: string;
  priorityRaw?: string;
  cwd?: string;
}

const catalogSetRequest = (
  input: CatalogSetInput,
): { ok: true; request: Record<string, unknown> } | { ok: false } => {
  if (!input.profileId || !input.adapterId || input.model === undefined || !input.goodFor) {
    return { ok: false };
  }
  const priority = nonNegativeInt(input.priorityRaw, 'priority');
  if (priority === 'error') return { ok: false };
  return {
    ok: true,
    request: {
      id: input.profileId,
      title: input.profileId,
      adapterId: input.adapterId,
      model: input.model === 'none' ? null : input.model,
      costTier: input.costTier ?? 'standard',
      capabilities: input.capabilities ?? [],
      goodFor: input.goodFor,
      priority: priority ?? 0,
      enabled: input.disable !== true,
      scope: input.scope ?? 'db',
      cwd: input.cwd ?? '/work',
    },
  };
};

interface RunInput {
  sub?: string;
  id?: string;
  rootFlag?: string;
  cwd?: string;
  runKind?: string;
  kind?: string;
  title?: string;
  metaRaw?: string;
  state?: string;
  limitRaw?: string;
  defaultCwd: string;
}

const runRequest = (
  input: RunInput,
): { ok: true; method: string; request: Record<string, unknown> } | { ok: false } => {
  const sub = input.sub ?? 'list';
  if (sub === 'create') {
    const meta = parseJsonObject(input.metaRaw, 'meta');
    if (meta === 'error') return { ok: false };
    return {
      ok: true,
      method: 'runs.create',
      request: {
        cwd: input.cwd ?? input.defaultCwd,
        ...((input.runKind ?? input.kind !== undefined) ? { kind: input.runKind ?? input.kind } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(meta !== undefined ? { meta } : {}),
      },
    };
  }
  if (sub === 'get') {
    const id = input.id ?? input.rootFlag;
    return { ok: true, method: 'runs.get', request: id !== undefined ? { id } : {} };
  }
  if (sub === 'close') {
    const id = input.id ?? input.rootFlag;
    return {
      ok: true,
      method: 'runs.close',
      request: { ...(id !== undefined ? { id } : {}), state: input.state ?? 'completed' },
    };
  }
  if (sub !== 'list') return { ok: false };
  const limit = nonNegativeInt(input.limitRaw, 'limit');
  if (limit === 'error') return { ok: false };
  const kind = input.runKind ?? input.kind;
  return {
    ok: true,
    method: 'runs.list',
    request: {
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(input.state !== undefined ? { state: input.state } : {}),
      ...(limit !== undefined ? { limit } : {}),
    },
  };
};

const reportArtifacts = (
  rawFlags: readonly string[],
): { ok: true; artifacts: Array<{ label: string; path: string }> } | { ok: false } => {
  const artifacts: Array<{ label: string; path: string }> = [];
  for (const raw of rawFlags) {
    const eq = raw.indexOf('=');
    if (eq <= 0 || raw.slice(0, eq).trim() === '' || raw.slice(eq + 1).trim() === '') {
      return { ok: false };
    }
    artifacts.push({ label: raw.slice(0, eq).trim(), path: raw.slice(eq + 1).trim() });
  }
  return { ok: true, artifacts };
};

interface SpawnInput {
  profileId?: string;
  forCaps?: string[];
  adapterId?: string;
  model?: string;
  role?: string;
  brief?: string;
  defer?: boolean;
  maxChildCostTier?: string;
  maxTurnsRaw?: string;
  maxConcurrentRaw?: string;
  maxDepthRaw?: string;
  turnTimeoutRaw?: string;
  allowSpawn?: boolean;
  explicitSettle?: boolean;
  wakeParent?: boolean;
  workspaceMode?: string;
  includeDirty?: boolean;
  dependsOn?: string[];
  onDepFailure?: string;
  inspectParticipantIds?: string[];
  idempotencyKey?: string;
  metaRaw?: string;
  cwd?: string;
}

const SPAWN_SCOPES = [
  'spawn',
  'message',
  'inbox',
  'report',
  'cancel-self',
  'cancel-child',
  'journal-read',
  'workspace-diff',
  'workspace-integrate',
];

const spawnRequest = (
  input: SpawnInput,
): { ok: true; request: Record<string, unknown>; scopes?: string[] } | { ok: false } => {
  const role = input.role;
  const brief = input.brief ?? '';
  if (!role || (!input.defer && brief.trim() === '')) return { ok: false };
  const maxTurns = nonNegativeInt(input.maxTurnsRaw, 'max-turns');
  const maxConcurrent = nonNegativeInt(input.maxConcurrentRaw, 'max-concurrent');
  const maxDepth = nonNegativeInt(input.maxDepthRaw, 'max-depth');
  const turnTimeout = nonNegativeInt(input.turnTimeoutRaw, 'turn-timeout');
  if (maxTurns === 'error' || maxConcurrent === 'error' || maxDepth === 'error' || turnTimeout === 'error') {
    return { ok: false };
  }
  const meta = parseJsonObject(input.metaRaw, 'meta');
  if (meta === 'error') return { ok: false };
  const caps: Record<string, unknown> = {
    ...(input.maxChildCostTier !== undefined ? { maxCostTier: input.maxChildCostTier } : {}),
    ...(maxTurns !== undefined ? { maxTurnsPerParticipant: maxTurns } : {}),
    ...(maxConcurrent !== undefined ? { maxConcurrent } : {}),
    ...(maxDepth !== undefined ? { maxDepth } : {}),
    ...(turnTimeout !== undefined ? { turnTimeoutMs: turnTimeout * 1000 } : {}),
  };
  const scopes = input.allowSpawn === true ? SPAWN_SCOPES : undefined;
  return {
    ok: true,
    ...(scopes !== undefined ? { scopes } : {}),
    request: {
      ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
      ...(input.forCaps !== undefined
        ? {
            match: {
              capabilities: input.forCaps,
              ...(input.maxChildCostTier !== undefined ? { maxCostTier: input.maxChildCostTier } : {}),
            },
          }
        : {}),
      ...(input.adapterId !== undefined ? { adapterId: input.adapterId } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.maxChildCostTier !== undefined ? { maxCostTier: input.maxChildCostTier } : {}),
      cwd: input.cwd ?? '/work',
      role,
      brief,
      ...(input.defer === true ? { deferPrompt: true } : {}),
      ...(input.workspaceMode !== undefined
        ? { workspaceMode: input.workspaceMode }
        : { workspaceMode: 'shared' }),
      ...(input.includeDirty === true ? { includeDirty: true } : { includeDirty: false }),
      ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
      ...(input.onDepFailure !== undefined ? { onDepFailure: input.onDepFailure } : {}),
      ...(input.inspectParticipantIds !== undefined
        ? { inspectParticipantIds: input.inspectParticipantIds }
        : {}),
      ...(scopes !== undefined ? { scopes } : {}),
      ...(Object.keys(caps).length > 0 ? { caps } : {}),
      autoSettle: input.explicitSettle === true ? 'explicit_only' : 'on_turn_end',
      ...(input.wakeParent === true ? { wakeParentOnEvent: true } : {}),
      ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(meta !== undefined ? { meta } : {}),
    },
  };
};

type StatePutInput = {
  sub: string;
  key?: string;
  valueRaw?: string;
  create?: boolean;
  expectedVersionRaw?: string;
  rootId?: string;
  prefix?: string;
  limitRaw?: string;
};

const stateRequest = (
  input: StatePutInput,
): { ok: true; method: string; request?: Record<string, unknown> } | { ok: false } => {
  if (input.sub === 'get') {
    if (!input.key) return { ok: false };
    return {
      ok: true,
      method: 'state.get',
      request: { key: input.key, ...(input.rootId !== undefined ? { rootId: input.rootId } : {}) },
    };
  }
  if (input.sub === 'put' || input.sub === 'cas') {
    if (!input.key || input.valueRaw === undefined) return { ok: false };
    let value: unknown;
    try {
      value = JSON.parse(input.valueRaw);
    } catch {
      return { ok: false };
    }
    const expected = input.create === true ? 0 : nonNegativeInt(input.expectedVersionRaw, 'expected-version');
    if (input.sub === 'cas' && expected === undefined) return { ok: false };
    if (expected === 'error') return { ok: false };
    return {
      ok: true,
      method: 'state.put',
      request: {
        key: input.key,
        value,
        ...(expected !== undefined ? { expectedVersion: expected } : {}),
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
      },
    };
  }
  if (input.sub === 'delete') {
    if (!input.key) return { ok: false };
    const expected = nonNegativeInt(input.expectedVersionRaw, 'expected-version');
    if (expected === 'error') return { ok: false };
    return {
      ok: true,
      method: 'state.delete',
      request: {
        key: input.key,
        ...(expected !== undefined ? { expectedVersion: expected } : {}),
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
      },
    };
  }
  if (input.sub !== 'list') return { ok: false };
  const limit = nonNegativeInt(input.limitRaw, 'limit');
  if (limit === 'error') return { ok: false };
  return {
    ok: true,
    method: 'state.list',
    request: {
      ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
      ...(input.prefix !== undefined ? { prefix: input.prefix } : {}),
      ...(limit !== undefined ? { limit } : {}),
    },
  };
};

const sendArgs = (
  toFlag: string | undefined,
  words: readonly string[],
): { ok: true; to: string; body: string } | { ok: false } => {
  const to = toFlag ?? words[0];
  const body = (toFlag !== undefined ? words : words.slice(1)).join(' ');
  if (to === undefined || body.trim() === '') return { ok: false };
  return { ok: true, to, body };
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'agent_client_resolution') {
    if (planEnvClient({}).kind !== 'local') return false;
    if (planEnvClient({ DIRIJEN_AGENT_ENDPOINT: '   ', DIRIJEN_AGENT_TOKEN: 'tok' }).kind !== 'local') {
      return false;
    }
    const missingToken = planEnvClient({
      DIRIJEN_AGENT_ENDPOINT: ' /tmp/sock ',
      DIRIJEN_AGENT_TOKEN: '   ',
    });
    if (missingToken.kind !== 'invalid') return false;
    if (!missingToken.message.includes('DIRIJEN_AGENT_TOKEN')) return false;
    const tcp = planEnvClient({
      DIRIJEN_AGENT_ENDPOINT: ' tcp://host:9000 ',
      DIRIJEN_AGENT_TOKEN: ' scoped ',
    });
    if (tcp.kind !== 'configured') return false;
    if (tcp.config.endpoint !== 'tcp://host:9000' || tcp.config.token !== 'scoped') return false;
    if (tcp.config.transport !== 'tcp') return false;
    const unix = planEnvClient({ DIRIJEN_AGENT_ENDPOINT: '/tmp/sock', DIRIJEN_AGENT_TOKEN: 't' });
    if (unix.kind !== 'configured' || unix.config.transport !== 'unix') return false;
    if (planLocalClient(null, 'tok').kind !== 'missing') return false;
    if (planLocalClient({ endpoint: '/tmp/sock', transport: 'unix' }, null).kind !== 'missing') {
      return false;
    }
    const local = planLocalClient({ endpoint: '/tmp/sock', transport: 'unix' }, 'tok');
    if (local.kind !== 'configured') return false;
    return (
      local.config.endpoint === '/tmp/sock' &&
      local.config.transport === 'unix' &&
      local.config.token === 'tok'
    );
  }
  if (id === 'daemon_bootstrap_plan') {
    const ready = planDaemonBootstrap({
      pingOk: true,
      entryPath: undefined,
      stateDir: '/state',
      adapterSpecs: [],
    });
    if (ready.kind !== 'ready') return false;
    const missing = planDaemonBootstrap({
      pingOk: false,
      entryPath: undefined,
      stateDir: '/state',
      adapterSpecs: [],
    });
    if (missing.kind !== 'missing_entry') return false;
    const spawn = planDaemonBootstrap({
      pingOk: false,
      entryPath: '/cli.ts',
      stateDir: '/state',
      adapterSpecs: ['a', 'b'],
    });
    if (spawn.kind !== 'spawn') return false;
    if (spawn.attempts !== 100 || spawn.pollMs !== 30) return false;
    if (spawn.pollTimeoutMs !== 300 || spawn.readyTimeoutMs !== 500) return false;
    if (spawn.argv.join('|') !== '/cli.ts|agent|--state-dir|/state|--adapter|a|--adapter|b|daemon') {
      return false;
    }
    const direct = daemonSpawnArgv('/cli.ts', '/s', ['x']);
    return direct.join('|') === '/cli.ts|agent|--state-dir|/s|--adapter|x|daemon';
  }
  if (id === 'catalog_validation') {
    if (catalogSetRequest({}).ok) return false;
    if (catalogSetRequest({ profileId: 'p', adapterId: 'a', goodFor: 'g' }).ok) return false;
    if (catalogSetRequest({ profileId: 'p', adapterId: 'a', model: '', goodFor: 'g' }).ok !== true)
      return false;
    if (catalogSetRequest({ profileId: 'p', adapterId: 'a', model: 'm', goodFor: '' }).ok) return false;
    if (
      catalogSetRequest({ profileId: 'p', adapterId: 'a', model: 'm', goodFor: 'g', priorityRaw: '-1' }).ok
    ) {
      return false;
    }
    const built = catalogSetRequest({
      profileId: 'p',
      adapterId: 'a',
      model: 'none',
      goodFor: 'g',
      disable: true,
    });
    if (!built.ok) return false;
    if (built.request['model'] !== null) return false;
    if (built.request['costTier'] !== 'standard' || built.request['scope'] !== 'db') return false;
    if (built.request['enabled'] !== false || built.request['priority'] !== 0) return false;
    if ((built.request['capabilities'] as string[]).length !== 0) return false;
    return true;
  }
  if (id === 'catalog_dispatch') {
    if (listFlag(['a,b', ' c ', ''])?.join(',') !== 'a,b,c') return false;
    if (listFlag(['', ' ']) !== undefined) return false;
    // `--discover` wins before the list/recommend branches; `--for` selects recommend.
    const decide = (discover: boolean, forCaps: string[] | undefined): 'discover' | 'recommend' | 'list' => {
      if (discover) return 'discover';
      if (forCaps !== undefined && forCaps.length > 0) return 'recommend';
      return 'list';
    };
    if (decide(true, ['x']) !== 'discover') return false;
    if (decide(false, ['x']) !== 'recommend') return false;
    if (decide(false, []) !== 'list') return false;
    if (decide(false, undefined) !== 'list') return false;
    const listRequest = (all: boolean, maxCostTier: string | undefined): Record<string, unknown> => ({
      cwd: '/work',
      onlyReady: !all,
      ...(maxCostTier !== undefined ? { maxCostTier } : {}),
    });
    const listed = listRequest(false, 'standard');
    if (listed['onlyReady'] !== true || listed['maxCostTier'] !== 'standard') return false;
    if (listRequest(true, undefined)['onlyReady'] !== false) return false;
    return true;
  }
  if (id === 'daemon_status_stop') {
    const statusPlan = (hasDescriptor: boolean, json: boolean): { say: string; jsonValue: unknown } => {
      if (!hasDescriptor)
        return json ? { say: '', jsonValue: null } : { say: 'no coordination host', jsonValue: null };
      return { say: 'descriptor', jsonValue: 'descriptor' };
    };
    if (statusPlan(false, false).say !== 'no coordination host') return false;
    if (statusPlan(false, true).say !== '') return false;
    if (statusPlan(true, true).jsonValue !== 'descriptor') return false;
    const stopPlan = (hasDescriptor: boolean, alive: boolean): 'no_host' | 'kill' => {
      if (!hasDescriptor || !alive) return 'no_host';
      return 'kill';
    };
    if (stopPlan(false, true) !== 'no_host') return false;
    if (stopPlan(true, false) !== 'no_host') return false;
    if (stopPlan(true, true) !== 'kill') return false;
    if (nonNegativeInt('0', 'idle-ttl') !== 0) return false;
    // idle-ttl default 300 and 0 disables the idle timer (httpStatus JSON reporting toggles).
    const idleMs = (raw: string | undefined): number => {
      const seconds = nonNegativeInt(raw, 'idle-ttl');
      if (seconds === 'error') return 0;
      return (seconds ?? CLI_DEFAULTS.daemonIdleTtlSeconds) * 1000;
    };
    if (idleMs(undefined) !== 300_000) return false;
    if (idleMs('0') !== 0) return false;
    return idleMs('5') === 5000;
  }
  if (id === 'events_wait_emit') {
    const waitDefaults = (
      afterSeqRaw: string | undefined,
      rootFlag: string | undefined,
      envRootRaw: string | undefined,
      timeoutRaw: string | undefined,
    ): { afterSeq: number; rootId?: string; timeoutMs: number } | 'error' => {
      const afterSeq = nonNegativeInt(afterSeqRaw, 'after-seq');
      if (afterSeq === 'error') return 'error';
      const envRoot = envRootRaw?.trim();
      const rootId = rootFlag ?? (envRoot !== undefined && envRoot !== '' ? envRoot : undefined);
      const timeout = timeoutMs(timeoutRaw, CLI_DEFAULTS.waitTimeoutSeconds);
      if (timeout === 'error') return 'error';
      return {
        afterSeq: afterSeq ?? 0,
        ...(rootId !== undefined ? { rootId } : {}),
        timeoutMs: timeout,
      };
    };
    const defaults = waitDefaults(undefined, undefined, '  env-root  ', undefined);
    if (defaults === 'error') return false;
    if (
      defaults.afterSeq !== 0 ||
      defaults.rootId !== 'env-root' ||
      defaults.timeoutMs !== CLI_DEFAULTS.waitTimeoutSeconds * 1000
    ) {
      return false;
    }
    const flagWins = waitDefaults('2', 'flag-root', 'env-root', '5');
    if (flagWins === 'error' || flagWins.rootId !== 'flag-root' || flagWins.timeoutMs !== 5000) return false;
    if (waitDefaults('-1', undefined, undefined, undefined) !== 'error') return false;
    if (
      timeoutMs(
        undefined,
        CLI_DEFAULTS.waitTimeoutSeconds,
        { [CLI_ENV_KEYS.waitTimeoutSeconds]: '45' },
        CLI_ENV_KEYS.waitTimeoutSeconds,
      ) !== 45_000
    ) {
      return false;
    }
    if (
      timeoutMs(
        '5',
        CLI_DEFAULTS.waitTimeoutSeconds,
        { [CLI_ENV_KEYS.waitTimeoutSeconds]: '45' },
        CLI_ENV_KEYS.waitTimeoutSeconds,
      ) !== 5_000
    ) {
      return false;
    }
    // `wait` exits 3 when no event settled; `event emit` requires `emit` and a type.
    const emitDecision = (sub: string | undefined, type: string | undefined): 'error' | 'append' => {
      if (sub !== 'emit' || type === undefined || type === '') return 'error';
      return 'append';
    };
    if (emitDecision('emit', 'recipe.x') !== 'append') return false;
    if (emitDecision('other', 'recipe.x') !== 'error') return false;
    if (emitDecision('emit', '') !== 'error') return false;
    if (emitDecision('emit', undefined) !== 'error') return false;
    const data = parseJsonObject(undefined, 'data');
    if (data === undefined) return true;
    return false;
  }
  if (id === 'messages_send_ask') {
    const withoutTo = sendArgs(undefined, ['addr', 'hello', 'world']);
    if (!withoutTo.ok || withoutTo.to !== 'addr' || withoutTo.body !== 'hello world') return false;
    const withTo = sendArgs('addr', ['hello', 'world']);
    if (!withTo.ok || withTo.to !== 'addr' || withTo.body !== 'hello world') return false;
    if (sendArgs(undefined, ['addr']).ok) return false;
    if (sendArgs('addr', ['   ']).ok) return false;
    const sendRequest = (
      to: string,
      body: string,
      flags: FlagMap,
      hasSteer: boolean,
    ): Record<string, unknown> => ({
      to,
      kind: flags['kind'] ?? 'instruction',
      body,
      wake: flags['no-wake'] === undefined,
      onBusy: hasSteer ? 'steer' : 'queue',
      ...(flags['thread'] !== undefined ? { threadId: flags['thread'] } : {}),
      ...(flags['idempotency-key'] !== undefined ? { idempotencyKey: flags['idempotency-key'] } : {}),
    });
    const sent = sendRequest('addr', 'hi', { kind: 'notice', thread: 't1' }, false);
    if (sent['kind'] !== 'notice' || sent['wake'] !== true || sent['onBusy'] !== 'queue') return false;
    if (sent['threadId'] !== 't1') return false;
    const steered = sendRequest('addr', 'hi', { 'no-wake': '1' }, true);
    if (steered['wake'] !== false || steered['onBusy'] !== 'steer') return false;
    // ask: question requires non-empty body; defaults to parent; wait timeout 180s.
    const askRequest = (
      question: string,
      flags: FlagMap,
      options: string[] | undefined,
    ): { ok: boolean; request?: Record<string, unknown>; timeoutMs?: number } => {
      if (question.trim() === '') return { ok: false };
      const request = {
        to: flags['to'] ?? 'parent',
        kind: 'question',
        body: question,
        ...(options !== undefined ? { options } : {}),
      };
      // `--no-wait` still sends the question; it only skips messages.wait.
      if (flags['no-wait'] !== undefined) return { ok: true, request };
      const timeout = timeoutMs(flags['timeout'], CLI_DEFAULTS.askTimeoutSeconds);
      if (timeout === 'error') return { ok: false };
      return { ok: true, timeoutMs: timeout, request };
    };
    const ask = askRequest('why?', {}, undefined);
    if (
      !ask.ok ||
      ask.timeoutMs !== CLI_DEFAULTS.askTimeoutSeconds * 1000 ||
      ask.request?.['to'] !== 'parent'
    )
      return false;
    if (
      timeoutMs(
        undefined,
        CLI_DEFAULTS.askTimeoutSeconds,
        { [CLI_ENV_KEYS.askTimeoutSeconds]: '12' },
        CLI_ENV_KEYS.askTimeoutSeconds,
      ) !== 12_000
    ) {
      return false;
    }
    const askNoWait = askRequest('why?', { 'no-wait': '1' }, ['a,b']);
    if (!askNoWait.ok || askNoWait.timeoutMs !== undefined) return false;
    if (askNoWait.request === undefined) return false;
    if (askRequest('   ', {}, undefined).ok) return false;
    return askRequest('why?', { to: 'child' }, ['a']).request?.['to'] === 'child';
  }
  if (id === 'messages_reply_inbox_channel') {
    const replyValid = (
      messageId: string | undefined,
      answer: string | undefined,
      option: string | undefined,
    ): boolean => messageId !== undefined && (answer !== undefined || option !== undefined);
    if (!replyValid('m1', 'yes', undefined)) return false;
    if (!replyValid('m1', undefined, 'ok')) return false;
    if (replyValid(undefined, 'yes', 'ok')) return false;
    if (replyValid('m1', undefined, undefined)) return false;
    const inboxRequest = (flags: FlagMap, unread: boolean): Record<string, unknown> => ({
      ...(unread ? { status: ['pending'], markDelivered: flags['no-ack'] === undefined } : {}),
      ...(flags['thread'] !== undefined ? { threadId: flags['thread'] } : {}),
      ...(flags['limit'] !== undefined ? { limit: nonNegativeInt(flags['limit'], 'limit') } : {}),
    });
    const unreadReq = inboxRequest({}, true);
    if ((unreadReq['status'] as string[])[0] !== 'pending' || unreadReq['markDelivered'] !== true)
      return false;
    const noAck = inboxRequest({ 'no-ack': '1' }, true);
    if (noAck['markDelivered'] !== false) return false;
    if (Object.keys(inboxRequest({}, false)).length !== 0) return false;
    // channel: sub defaults read; name required; post defaults kind notice and wake false.
    const channelPlan = (
      subRaw: string | undefined,
      name: string | undefined,
      body: string,
      flags: FlagMap,
    ): { ok: false } | { ok: true; action: 'post' | 'read'; request: Record<string, unknown> } => {
      const sub = subRaw ?? 'read';
      if (name === undefined || name === '') return { ok: false };
      let to: string;
      try {
        to = channelAddress(name);
      } catch {
        return { ok: false };
      }
      if (sub === 'post') {
        if (body.trim() === '') return { ok: false };
        return {
          ok: true,
          action: 'post',
          request: {
            to,
            kind: flags['kind'] ?? 'notice',
            body,
            wake: false,
          },
        };
      }
      if (sub !== 'read') return { ok: false };
      const after = nonNegativeInt(flags['after-seq'], 'after-seq');
      if (after === 'error') return { ok: false };
      return {
        ok: true,
        action: 'read',
        request: {
          to,
          ...(after !== undefined ? { afterSeq: after } : {}),
          ...(flags['thread'] !== undefined ? { threadId: flags['thread'] } : {}),
        },
      };
    };
    const post = channelPlan('post', 'general', 'hello', {});
    if (
      !post.ok ||
      post.action !== 'post' ||
      post.request['kind'] !== 'notice' ||
      post.request['wake'] !== false
    ) {
      return false;
    }
    if (channelPlan('post', 'general', '   ', {}).ok) return false;
    if (channelPlan('post', undefined, 'hello', {}).ok) return false;
    if (channelPlan('bogus', 'general', 'hello', {}).ok) return false;
    const read = channelPlan(undefined, 'general', '', { 'after-seq': '3' });
    if (!read.ok || read.action !== 'read' || read.request['afterSeq'] !== 3) return false;
    return true;
  }
  if (id === 'participants_attach_cancel') {
    const attachPlan = (
      sessionId: string | undefined,
      roleFlag: string | undefined,
      parentId: string | undefined,
      env: Record<string, string | undefined>,
      explicitSettle: boolean,
    ): Record<string, unknown> => {
      const role = roleFlag ?? (sessionId === undefined ? 'coordinator' : 'participant');
      const parentSessionId =
        parentId === undefined && !participantEnv(env) ? env['DIRIJEN_SESSION_ID'] : undefined;
      return {
        ...(sessionId !== undefined ? { sessionId } : {}),
        cwd: '/work',
        role,
        ...(parentId !== undefined ? { parentId } : {}),
        ...(parentSessionId !== undefined ? { parentSessionId } : {}),
        ...(explicitSettle ? { autoSettle: 'explicit_only' } : {}),
      };
    };
    const coord = attachPlan(undefined, undefined, undefined, {}, false);
    if (coord['role'] !== 'coordinator' || 'sessionId' in coord) return false;
    const part = attachPlan('ses_1', undefined, undefined, { DIRIJEN_SESSION_ID: 'parent-ses' }, false);
    if (part['role'] !== 'participant' || part['sessionId'] !== 'ses_1') return false;
    if (part['parentSessionId'] !== 'parent-ses') return false;
    const inChild = attachPlan(
      'ses_1',
      'worker',
      undefined,
      { DIRIJEN_AGENT_PARENT: '1', DIRIJEN_SESSION_ID: 'x' },
      true,
    );
    if (inChild['role'] !== 'worker' || 'parentSessionId' in inChild) return false;
    if (inChild['autoSettle'] !== 'explicit_only') return false;
    const withParent = attachPlan('ses_1', 'worker', 'p1', { DIRIJEN_SESSION_ID: 'x' }, false);
    if (withParent['parentId'] !== 'p1' || 'parentSessionId' in withParent) return false;

    const cancelRequest = (
      participantId: string | undefined,
      reason: string | undefined,
      cascade: boolean,
    ): { ok: false } | { ok: true; request: Record<string, unknown> } => {
      if (!participantId) return { ok: false };
      return {
        ok: true,
        request: {
          participantId,
          ...(reason !== undefined ? { reason } : {}),
          cascade,
        },
      };
    };
    if (cancelRequest(undefined, 'r', true).ok) return false;
    const cancelled = cancelRequest('p1', undefined, true);
    if (!cancelled.ok || cancelled.request['cascade'] !== true || 'reason' in cancelled.request) return false;
    const withReason = cancelRequest('p1', 'stop', false);
    if (!withReason.ok || withReason.request['reason'] !== 'stop') return false;
    return true;
  }
  if (id === 'participants_progress_report') {
    const progress = (body: string): boolean => body.trim() !== '';
    if (!progress('working')) return false;
    if (progress('   ')) return false;
    if (reportArtifacts([]).ok !== true) return false;
    if (reportArtifacts(['name=path']).ok !== true) return false;
    const parsed = reportArtifacts([' a = /x ', 'b=/y']);
    if (!parsed.ok || parsed.artifacts.length !== 2) return false;
    if (parsed.artifacts[0]?.label !== 'a' || parsed.artifacts[0]?.path !== '/x') return false;
    if (parsed.artifacts[1]?.label !== 'b' || parsed.artifacts[1]?.path !== '/y') return false;
    if (reportArtifacts(['noequals']).ok) return false;
    if (reportArtifacts(['=path']).ok) return false;
    if (reportArtifacts(['label=']).ok) return false;
    if (reportArtifacts([' =path']).ok) return false;
    const reportRequest = (
      outcome: string | undefined,
      summary: string | undefined,
      artifacts: Array<{ label: string; path: string }>,
    ): { ok: false } | { ok: true; request: Record<string, unknown> } => {
      if (!outcome || !summary) return { ok: false };
      return {
        ok: true,
        request: {
          outcome,
          summary,
          ...(artifacts.length > 0 ? { artifacts } : {}),
        },
      };
    };
    if (reportRequest(undefined, 's', []).ok) return false;
    if (reportRequest('succeeded', undefined, []).ok) return false;
    if (reportRequest('', 's', []).ok) return false;
    const rep = reportRequest('failed', 'boom', [{ label: 'log', path: '/l' }]);
    if (!rep.ok || (rep.request['artifacts'] as unknown[]).length !== 1) return false;
    const noArtifacts = reportRequest('succeeded', 'ok', []);
    return noArtifacts.ok && !('artifacts' in noArtifacts.request);
  }
  if (id === 'participants_status_diff_integrate') {
    const filterParticipants = <T extends { id: string; name?: string | null }>(
      list: readonly T[],
      filter: string | undefined,
    ): T[] => (filter === undefined ? [...list] : list.filter((p) => p.id === filter || p.name === filter));
    const ps = [
      { id: 'p1', name: 'alpha' },
      { id: 'p2', name: 'beta' },
    ];
    if (filterParticipants(ps, undefined).length !== 2) return false;
    if (filterParticipants(ps, 'alpha').length !== 1) return false;
    if (filterParticipants(ps, 'p2').length !== 1) return false;
    if (filterParticipants(ps, 'missing').length !== 0) return false;

    const diffValid = (participantId: string | undefined): boolean =>
      participantId !== undefined && participantId !== '';
    if (!diffValid('p1') || diffValid(undefined) || diffValid('')) return false;
    const diffRequest = (participantId: string, stat: boolean): Record<string, unknown> => ({
      participantId,
      stat,
    });
    if (diffRequest('p1', true)['stat'] !== true) return false;

    const integrateValid = (participantId: string | undefined, strategy: string | undefined): boolean =>
      Boolean(participantId) && Boolean(strategy);
    if (!integrateValid('p1', 'merge')) return false;
    if (integrateValid(undefined, 'merge') || integrateValid('p1', undefined)) return false;
    if (integrateValid('p1', '')) return false;
    const integrateRequest = (
      participantId: string,
      strategy: string,
      flags: FlagMap,
    ): Record<string, unknown> => ({
      participantId,
      strategy,
      dryRun: flags['dry-run'] !== undefined,
      keepConflict: flags['keep-conflict'] !== undefined,
      keepWorktree: flags['keep-worktree'] !== undefined,
    });
    const integ = integrateRequest('p1', 'patch', { 'dry-run': '1', 'keep-worktree': '1' });
    if (integ['dryRun'] !== true || integ['keepConflict'] !== false) return false;
    return integ['keepWorktree'] === true;
  }
  if (id === 'runs_dispatch') {
    const create = runRequest({ sub: 'create', runKind: 'recipe', title: 'T', defaultCwd: '/work' });
    if (!create.ok || create.method !== 'runs.create' || create.request['cwd'] !== '/work') return false;
    if (create.request['kind'] !== 'recipe' || create.request['title'] !== 'T') return false;
    const createKindFallback = runRequest({ sub: 'create', kind: 'k', cwd: '/c', defaultCwd: '/work' });
    if (!createKindFallback.ok || createKindFallback.request['cwd'] !== '/c') return false;
    if (createKindFallback.request['kind'] !== 'k') return false;
    const createMeta = runRequest({ sub: 'create', metaRaw: '{"a":1}', defaultCwd: '/work' });
    if (!createMeta.ok || (createMeta.request['meta'] as Record<string, unknown>)['a'] !== 1) return false;
    if (runRequest({ sub: 'create', metaRaw: '[]', defaultCwd: '/work' }).ok) return false;

    const get = runRequest({ sub: 'get', defaultCwd: '/work' });
    if (!get.ok || Object.keys(get.request).length !== 0) return false;
    const getById = runRequest({ sub: 'get', rootFlag: 'r1', defaultCwd: '/work' });
    if (!getById.ok || getById.request['id'] !== 'r1') return false;
    const closeDefault = runRequest({ sub: 'close', defaultCwd: '/work' });
    if (!closeDefault.ok || closeDefault.request['state'] !== 'completed' || 'id' in closeDefault.request) {
      return false;
    }
    const closeState = runRequest({ sub: 'close', id: 'r2', state: 'failed', defaultCwd: '/work' });
    if (!closeState.ok || closeState.request['state'] !== 'failed' || closeState.request['id'] !== 'r2') {
      return false;
    }
    const listDefault = runRequest({ defaultCwd: '/work' });
    if (
      !listDefault.ok ||
      listDefault.method !== 'runs.list' ||
      Object.keys(listDefault.request).length !== 0
    ) {
      return false;
    }
    const listFiltered = runRequest({
      sub: 'list',
      cwd: '/c',
      kind: 'k',
      state: 'completed',
      limitRaw: '5',
      defaultCwd: '/work',
    });
    if (!listFiltered.ok || listFiltered.request['limit'] !== 5) return false;
    if (listFiltered.request['cwd'] !== '/c' || listFiltered.request['state'] !== 'completed') return false;
    if (runRequest({ sub: 'list', limitRaw: '-1', defaultCwd: '/work' }).ok) return false;
    return !runRequest({ sub: 'bogus', defaultCwd: '/work' }).ok;
  }
  if (id === 'spawn_validation') {
    if (spawnRequest({}).ok) return false;
    if (spawnRequest({ role: 'worker' }).ok) return false;
    if (spawnRequest({ role: 'worker', brief: '   ' }).ok) return false;
    if (!spawnRequest({ role: 'worker', defer: true }).ok) return false;
    if (!spawnRequest({ role: 'worker', brief: 'task' }).ok) return false;
    if (spawnRequest({ role: 'worker', brief: 'task', maxTurnsRaw: '-1' }).ok) return false;
    if (spawnRequest({ role: 'worker', brief: 'task', maxConcurrentRaw: '1.5' }).ok) return false;
    if (spawnRequest({ role: 'worker', brief: 'task', maxDepthRaw: 'x' }).ok) return false;
    if (spawnRequest({ role: 'worker', brief: 'task', turnTimeoutRaw: '-2' }).ok) return false;
    if (spawnRequest({ role: 'worker', brief: 'task', metaRaw: '{bad' }).ok) return false;
    return true;
  }
  if (id === 'spawn_request_caps') {
    const built = spawnRequest({ role: 'worker', brief: 'task', maxChildCostTier: 'standard' });
    if (!built.ok) return false;
    if (built.scopes !== undefined) return false;
    if (built.request['workspaceMode'] !== 'shared' || built.request['includeDirty'] !== false) return false;
    if (built.request['autoSettle'] !== 'on_turn_end') return false;
    if ('deferPrompt' in built.request) return false;

    const guided = spawnRequest({
      role: 'worker',
      brief: 'task',
      allowSpawn: true,
      explicitSettle: true,
      wakeParent: true,
      workspaceMode: 'isolated',
      includeDirty: true,
      maxChildCostTier: 'standard',
      idempotencyKey: 'k1',
      maxTurnsRaw: '3',
      maxConcurrentRaw: '2',
      maxDepthRaw: '4',
      turnTimeoutRaw: '5',
      dependsOn: ['a', 'b'],
      onDepFailure: 'cancel',
      inspectParticipantIds: ['i1'],
      metaRaw: '{"x":1}',
      cwd: '/c',
    });
    if (!guided.ok || guided.scopes?.length !== 9) return false;
    if (!guided.scopes?.includes('spawn') || !guided.scopes?.includes('workspace-integrate')) return false;
    if (guided.request['autoSettle'] !== 'explicit_only') return false;
    if (guided.request['workspaceMode'] !== 'isolated' || guided.request['includeDirty'] !== true)
      return false;
    if (guided.request['wakeParentOnEvent'] !== true) return false;
    if (guided.request['idempotencyKey'] !== 'k1') return false;
    if (guided.request['cwd'] !== '/c') return false;
    if (
      guided.request['dependsOn'] !== undefined &&
      (guided.request['dependsOn'] as string[]).join(',') !== 'a,b'
    ) {
      return false;
    }
    if (guided.request['onDepFailure'] !== 'cancel') return false;
    const caps = guided.request['caps'] as Record<string, unknown>;
    if (caps['maxCostTier'] !== 'standard' || caps['maxTurnsPerParticipant'] !== 3) return false;
    if (caps['maxConcurrent'] !== 2 || caps['maxDepth'] !== 4 || caps['turnTimeoutMs'] !== 5000) {
      return false;
    }
    const deferred = spawnRequest({ role: 'coordinator', defer: true, maxTurnsRaw: '0' });
    if (!deferred.ok || deferred.request['deferPrompt'] !== true) return false;
    if ((deferred.request['caps'] as Record<string, unknown>)['maxTurnsPerParticipant'] !== 0) return false;
    const withMatch = spawnRequest({ role: 'w', brief: 'b', forCaps: ['code'], maxChildCostTier: 'premium' });
    if (!withMatch.ok) return false;
    const match = withMatch.request['match'] as Record<string, unknown>;
    if ((match['capabilities'] as string[])[0] !== 'code' || match['maxCostTier'] !== 'premium') return false;
    return true;
  }
  if (id === 'state_crud') {
    const getMissingKey = stateRequest({ sub: 'get' });
    if (getMissingKey.ok) return false;
    const got = stateRequest({ sub: 'get', key: 'k', rootId: 'r' });
    if (!got.ok || got.method !== 'state.get') return false;
    if (got.request?.['key'] !== 'k' || got.request?.['rootId'] !== 'r') return false;

    const put = stateRequest({ sub: 'put', key: 'k', valueRaw: '{"a":1}' });
    if (!put.ok || put.method !== 'state.put') return false;
    if ((put.request?.['value'] as Record<string, unknown> | undefined)?.['a'] !== 1) return false;
    if (put.request?.['expectedVersion'] !== undefined) return false;
    const putVer = stateRequest({
      sub: 'put',
      key: 'k',
      valueRaw: 'null',
      expectedVersionRaw: '2',
      rootId: 'r',
    });
    if (!putVer.ok || putVer.request?.['expectedVersion'] !== 2 || putVer.request?.['rootId'] !== 'r')
      return false;
    if (putVer.request?.['value'] !== null) return false;
    if (stateRequest({ sub: 'put', key: 'k' }).ok) return false;
    if (stateRequest({ sub: 'put', valueRaw: '{}' }).ok) return false;
    if (stateRequest({ sub: 'put', key: 'k', valueRaw: '{bad' }).ok) return false;
    if (stateRequest({ sub: 'put', key: 'k', valueRaw: '{}', expectedVersionRaw: '-1' }).ok) return false;

    const delMissing = stateRequest({ sub: 'delete' });
    if (delMissing.ok) return false;
    const del = stateRequest({ sub: 'delete', key: 'k', expectedVersionRaw: '0', rootId: 'r' });
    if (!del.ok || del.method !== 'state.delete') return false;
    if (del.request?.['expectedVersion'] !== 0) return false;
    if (stateRequest({ sub: 'delete', key: 'k', expectedVersionRaw: '1.5' }).ok) return false;

    const list = stateRequest({ sub: 'list', prefix: 'p', limitRaw: '3', rootId: 'r' });
    if (!list.ok || list.method !== 'state.list') return false;
    if (
      list.request?.['prefix'] !== 'p' ||
      list.request?.['limit'] !== 3 ||
      list.request?.['rootId'] !== 'r'
    ) {
      return false;
    }
    if (stateRequest({ sub: 'list', limitRaw: '-1' }).ok) return false;
    return !stateRequest({ sub: 'bogus' }).ok;
  }
  if (id === 'state_cas') {
    if (stateRequest({ sub: 'cas', key: 'k', valueRaw: '{}' }).ok) return false;
    const created = stateRequest({ sub: 'cas', key: 'k', valueRaw: '{}', create: true });
    if (!created.ok || created.method !== 'state.put') return false;
    if (created.request?.['expectedVersion'] !== 0) return false;
    const versioned = stateRequest({ sub: 'cas', key: 'k', valueRaw: '{}', expectedVersionRaw: '7' });
    if (!versioned.ok || versioned.request?.['expectedVersion'] !== 7) return false;
    if (stateRequest({ sub: 'cas', key: 'k', valueRaw: '{bad', create: true }).ok) return false;
    if (stateRequest({ sub: 'cas', key: 'k', valueRaw: '{}', expectedVersionRaw: '-1' }).ok) return false;
    // create wins over expected-version (create -> 0, no version lookup).
    const both = stateRequest({
      sub: 'cas',
      key: 'k',
      valueRaw: '{}',
      create: true,
      expectedVersionRaw: '99',
    });
    return both.ok && both.request?.['expectedVersion'] === 0;
  }
  return false;
};

export const checkCliAgentCommandsCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const cliAgentCommandsCasesHold = () => lastCase === 'none' || caseHolds;
