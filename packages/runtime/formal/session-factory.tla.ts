/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/factory.ts`
 * (`createSessionFactory`: id allocation skipping store/bus history,
 * `resolveNoAnswer` policy rules, and `build` defaults/preauth fields).
 *
 * State: id scenario (fresh/known store/bus history), adapter attention
 * structured capability, policy emptiness, and answer precedence case
 * (init/adapter/default with deny/defer/allow_once).
 * Bounds: 4 id scenarios × 2 capabilities × 2 policies × 7 precedence cases =
 * 112 cases.
 * Properties: ids increment past store and bus history without reuse; identity
 * calls follow documented sequencing; `resolveNoAnswer` picks explicit/adapter/
 * default in order, throws `PolicyRequiredError` for blind harnesses without a
 * policy or unresolvable `defer`, and `build` produces a `starting` session
 * with all documented defaults and pre-authorize flags.
 * Exclusions: persistence/store layout, adapter probe/process behavior, logger
 * text.
 * @covers packages/runtime/src/sessions/session/factory.ts
 */
import type { AgentAdapter, CreateSession, Session } from '@dirijen/protocol';
import { PolicyRequiredError } from '@dirijen/protocol';
import type { PolicyEngine } from '../src/policy.ts';
import { createSessionFactory } from '../src/sessions/session/factory.ts';

type IdScenario = 0 | 1 | 2 | 3;
type Answer = 'deny' | 'cancel' | 'defer' | 'allow_once';
type AnswerSource =
  | 'default_deny'
  | 'default_defer'
  | 'adapter_deny'
  | 'adapter_defer'
  | 'init_deny'
  | 'init_defer'
  | 'init_allow';

let idScenario: IdScenario = 0;
let canAsk: 0 | 1 = 1;
let policyEmpty: 0 | 1 = 1;
let answerSource: AnswerSource = 'default_deny';

export const chooseFactoryInputs = (
  ids: IdScenario,
  ask: 0 | 1,
  emptyPolicy: 0 | 1,
  source: AnswerSource,
) => {
  idScenario = ids;
  canAsk = ask;
  policyEmpty = emptyPolicy;
  answerSource = source;
};

const storeIds = (): string[] => {
  if (idScenario === 1) return ['ses_1', 'ses_2'];
  if (idScenario === 2) return ['ses_1'];
  if (idScenario === 3) return ['ses_3'];
  return [];
};

const busIds = (): string[] => {
  if (idScenario === 2) return ['ses_2', 'ses_4'];
  if (idScenario === 3) return ['ses_1'];
  return [];
};

const expectedId = (): string => {
  if (idScenario === 1) return 'ses_3';
  if (idScenario === 2) return 'ses_5';
  if (idScenario === 3) return 'ses_4';
  return 'ses_1';
};

const initAnswerOf = (): 'none' | Answer => {
  if (answerSource === 'init_deny') return 'deny';
  if (answerSource === 'init_defer') return 'defer';
  if (answerSource === 'init_allow') return 'allow_once';
  return 'none';
};

const adapterAnswerOf = (): 'none' | 'deny' | 'defer' => {
  if (answerSource === 'adapter_deny') return 'deny';
  if (answerSource === 'adapter_defer') return 'defer';
  return 'none';
};

const defaultAnswerOf = (): 'deny' | 'defer' => (answerSource === 'default_defer' ? 'defer' : 'deny');

const adapterOf = (): AgentAdapter =>
  ({
    id: 'a1',
    attention: { structured: canAsk === 1 },
    ...(adapterAnswerOf() === 'none' ? {} : { onNoAnswer: adapterAnswerOf() }),
  }) as unknown as AgentAdapter;

const initOf = (): CreateSession => ({
  adapterId: 'a1',
  cwd: '/work',
  ...(initAnswerOf() === 'none' ? {} : { onNoAnswer: initAnswerOf() as Answer }),
});

const policyOf = (): PolicyEngine => ({ isEmpty: () => policyEmpty === 1 }) as unknown as PolicyEngine;

const makeStore = (ids: string[]) => ({
  allSessions: () => ids.map((id) => ({ id }) as Session),
  getSession: (id: string) => (ids.includes(id) ? ({ id } as Session) : undefined),
});

const makeBus = (ids: string[]) => ({
  items: () => ids.map((sessionId) => ({ sessionId })),
  lastSeqFor: (id: string | null) => (id !== null && ids.includes(id) ? 1 : 0),
});

const makeFactory = () => {
  const store = makeStore(storeIds());
  return createSessionFactory({
    store: store as never,
    ...(busIds().length > 0 ? { bus: makeBus(busIds()) as never } : {}),
    policy: policyOf(),
    defaultOnNoAnswer: defaultAnswerOf(),
    now: () => 7,
  });
};

const resolvedAnswer = (): Answer => {
  if (initAnswerOf() !== 'none') return initAnswerOf() as Answer;
  if (adapterAnswerOf() !== 'none') return adapterAnswerOf() as Answer;
  return defaultAnswerOf();
};

const expectedResolveThrows = (): boolean => {
  if (canAsk === 1) return false;
  if (policyEmpty === 1 && initAnswerOf() === 'none') return true;
  return resolvedAnswer() === 'defer' && policyEmpty === 1;
};

export const factoryIdAllocationContract = () => {
  const factory = makeFactory();
  const init: CreateSession = { adapterId: 'a1', cwd: '/work' };
  const first = factory.build(adapterOf(), init, 'deny');
  const second = factory.build(adapterOf(), init, 'deny');
  return (
    first.id === expectedId() &&
    first.state === 'starting' &&
    first.nativeId === null &&
    first.forkFrom === null &&
    first.availableEfforts === undefined &&
    first.createdAt === 7 &&
    first.updatedAt === 7 &&
    first.lastSeq === 0 &&
    first.pendingAttention.length === 0 &&
    first.generation === 0 &&
    first.preAuthorized === (canAsk === 0) &&
    second.id === `ses_${Number(first.id.slice(4)) + 1}`
  );
};

export const resolveNoAnswerContract = () => {
  const factory = makeFactory();
  const shouldThrow = expectedResolveThrows();
  try {
    const answer = factory.resolveNoAnswer(adapterOf(), initOf());
    return !shouldThrow && answer === resolvedAnswer();
  } catch (error) {
    return shouldThrow && error instanceof PolicyRequiredError;
  }
};

export const buildDefaultsAndPreAuthorizeContract = () => {
  const factory = makeFactory();
  const init: CreateSession = {
    adapterId: 'a1',
    cwd: '/work',
    title: 'T',
    parentSessionId: 'p1',
    model: 'm1',
    permissionMode: 'ask',
    effort: 'high',
    mcpServers: [{ name: 'mcp', transport: 'stdio', command: 'srv' }],
    onNoAnswer: 'allow_once',
  };
  const built = factory.build(adapterOf(), init, 'deny');
  const emptyMcp = factory.build(adapterOf(), { adapterId: 'a1', cwd: '/work', mcpServers: [] }, 'deny');
  return (
    built.parentSessionId === 'p1' &&
    built.title === 'T' &&
    built.model === 'm1' &&
    built.permissionMode === 'ask' &&
    built.effort === 'high' &&
    built.mcpServers?.length === 1 &&
    built.preAuthorize !== null &&
    built.preAuthorize?.allow.length === 0 &&
    built.preAuthorize?.deny.length === 0 &&
    built.onNoAnswer === 'deny' &&
    emptyMcp.mcpServers === undefined &&
    emptyMcp.preAuthorize === null
  );
};
