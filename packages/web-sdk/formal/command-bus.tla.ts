/**
 * DIRECT — exercises `packages/web-sdk/src/client/plugins/command-bus.ts`
 * (`registerCommand`, `getRegisteredCommand`, `commandExtensionPoint`,
 * `registerCommandInterceptor`, `executeCommand`) on the real extension-point
 * singletons.
 *
 * State: priority-dedupe winners/dispose versions, interceptor next-once result
 * tags/call counters, short-circuit handler counter/result.
 * Bounds: three guarded scenarios (priority dedupe, double-`next` interceptor,
 * short-circuit interceptor), each registering and disposing its own entries
 * once, over 2 command ids and wildcard/specific interceptors. `Date.now` is
 * unused.
 * No constraints or symmetry reductions.
 * Exclusions: keybinding parsing/dispatch, `when` scope/state filters, host
 * store/active-scope updates, React rendering, locale-sensitive command sort
 * across distinct ids (`localeCompare`, unsupported by TLA-ts's Intl realm).
 */
import {
  commandExtensionPoint,
  executeCommand,
  getRegisteredCommand,
  registerCommand,
  registerCommandInterceptor,
} from '../src/client/plugins/command-bus.ts';

const tagOf = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  return 'other';
};

let priorityRan = false;
let priorityWinner = 'none';
let priorityTieWinner = 'none';
let priorityWinnerAfterHighDisposed = 'none';
let priorityAfterDispose = 'none';
let priorityTieAfterDispose = 'none';
let priorityVersionBeforeHighDispose = 0;
let priorityVersionAfterFirstHighDispose = 0;
let priorityVersionAfterSecondHighDispose = 0;

export const checkPriorityDedupe = () => {
  if (priorityRan) return;
  priorityRan = true;

  const disposeLow = registerCommand(
    { id: 'cmd-prio', title: 'low', handler: () => 'low' },
    { pluginId: 'p1', priority: 0 },
  );
  const disposeHigh = registerCommand(
    { id: 'cmd-prio', title: 'high', handler: () => 'high' },
    { pluginId: 'p1', priority: 10 },
  );
  const highWinner = getRegisteredCommand('cmd-prio');
  priorityWinner = highWinner === undefined ? 'missing' : highWinner.title;

  priorityVersionBeforeHighDispose = commandExtensionPoint.getSnapshot();
  disposeHigh();
  priorityVersionAfterFirstHighDispose = commandExtensionPoint.getSnapshot();
  disposeHigh();
  priorityVersionAfterSecondHighDispose = commandExtensionPoint.getSnapshot();

  const lowWinner = getRegisteredCommand('cmd-prio');
  priorityWinnerAfterHighDisposed = lowWinner === undefined ? 'missing' : lowWinner.title;
  disposeLow();
  const afterDispose = getRegisteredCommand('cmd-prio');
  priorityAfterDispose = afterDispose === undefined ? 'missing' : afterDispose.title;

  const disposeTieFirst = registerCommand(
    { id: 'cmd-tie', title: 'first', handler: () => 'first' },
    { pluginId: 'p1', priority: 5 },
  );
  const disposeTieSecond = registerCommand(
    { id: 'cmd-tie', title: 'second', handler: () => 'second' },
    { pluginId: 'p1', priority: 5 },
  );
  const tieWinner = getRegisteredCommand('cmd-tie');
  priorityTieWinner = tieWinner === undefined ? 'missing' : tieWinner.title;
  disposeTieFirst();
  disposeTieSecond();
  const tieAfterDispose = getRegisteredCommand('cmd-tie');
  priorityTieAfterDispose = tieAfterDispose === undefined ? 'missing' : tieAfterDispose.title;
};

let interceptorRan = false;
let handlerCalls = 0;
let wildcardCalls = 0;
let nextInvokedTwice = false;
let firstNextResult = 'none';
let secondNextResult = 'none';
let doubleNextCommandResult = 'none';

export const checkInterceptorNextOnce = async () => {
  if (interceptorRan) return;
  interceptorRan = true;

  const disposeCommand = registerCommand(
    {
      id: 'cmd-next',
      title: 'next',
      handler: () => {
        handlerCalls += 1;
        return 'handler-result';
      },
    },
    { pluginId: 'p1' },
  );
  const disposeWildcard = registerCommandInterceptor(
    '*',
    async (_ctx, next) => {
      wildcardCalls += 1;
      return await next();
    },
    { pluginId: 'p1', priority: 0 },
  );
  const disposeSpecific = registerCommandInterceptor(
    'cmd-next',
    async (_ctx, next) => {
      nextInvokedTwice = true;
      const first = await next();
      const second = await next();
      firstNextResult = tagOf(first);
      secondNextResult = tagOf(second);
      return undefined;
    },
    { pluginId: 'p1', priority: 10 },
  );

  const result = await executeCommand('cmd-next');
  doubleNextCommandResult = tagOf(result);
  disposeSpecific();
  disposeWildcard();
  disposeCommand();
};

let shortCircuitRan = false;
let shortCircuitHandlerCalls = 0;
let shortCircuitResult = 'none';

export const checkInterceptorShortCircuit = async () => {
  if (shortCircuitRan) return;
  shortCircuitRan = true;

  const disposeCommand = registerCommand(
    {
      id: 'cmd-short',
      title: 'short',
      handler: () => {
        shortCircuitHandlerCalls += 1;
        return 'handler';
      },
    },
    { pluginId: 'p1' },
  );
  const disposeInterceptor = registerCommandInterceptor('cmd-short', () => 'intercepted', {
    pluginId: 'p1',
    priority: 0,
  });
  const result = await executeCommand('cmd-short');
  shortCircuitResult = tagOf(result);
  disposeInterceptor();
  disposeCommand();
};

export const priorityDedupeHolds = () => {
  if (!priorityRan) return true;
  return (
    priorityWinner === 'high' &&
    priorityTieWinner === 'second' &&
    priorityWinnerAfterHighDisposed === 'low' &&
    priorityAfterDispose === 'missing' &&
    priorityTieAfterDispose === 'missing' &&
    priorityVersionAfterFirstHighDispose === priorityVersionBeforeHighDispose + 1 &&
    priorityVersionAfterSecondHighDispose === priorityVersionAfterFirstHighDispose
  );
};

export const interceptorNextRunsDownstreamOnce = () => {
  if (!interceptorRan) return true;
  return (
    nextInvokedTwice &&
    handlerCalls === 1 &&
    wildcardCalls === 1 &&
    firstNextResult === 'handler-result' &&
    secondNextResult === 'handler-result' &&
    doubleNextCommandResult === 'handler-result'
  );
};

export const shortCircuitSkipsHandler = () => {
  if (!shortCircuitRan) return true;
  return shortCircuitHandlerCalls === 0 && shortCircuitResult === 'intercepted';
};
