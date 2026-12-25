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
import { createClientRuntime } from '../src/client/plugins/runtime.ts';

const runtime = createClientRuntime();
const commandExtensionPoint = runtime.extensions.points.command;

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

  const disposeLow = runtime.commands.register(
    { id: 'cmd-prio', title: 'low', handler: () => 'low' },
    { pluginId: 'p1', priority: 0 },
  );
  const disposeHigh = runtime.commands.register(
    { id: 'cmd-prio', title: 'high', handler: () => 'high' },
    { pluginId: 'p1', priority: 10 },
  );
  const highWinner = runtime.commands.get('cmd-prio');
  priorityWinner = highWinner === undefined ? 'missing' : highWinner.title;

  priorityVersionBeforeHighDispose = commandExtensionPoint.getSnapshot();
  disposeHigh();
  priorityVersionAfterFirstHighDispose = commandExtensionPoint.getSnapshot();
  disposeHigh();
  priorityVersionAfterSecondHighDispose = commandExtensionPoint.getSnapshot();

  const lowWinner = runtime.commands.get('cmd-prio');
  priorityWinnerAfterHighDisposed = lowWinner === undefined ? 'missing' : lowWinner.title;
  disposeLow();
  const afterDispose = runtime.commands.get('cmd-prio');
  priorityAfterDispose = afterDispose === undefined ? 'missing' : afterDispose.title;

  const disposeTieFirst = runtime.commands.register(
    { id: 'cmd-tie', title: 'first', handler: () => 'first' },
    { pluginId: 'p1', priority: 5 },
  );
  const disposeTieSecond = runtime.commands.register(
    { id: 'cmd-tie', title: 'second', handler: () => 'second' },
    { pluginId: 'p1', priority: 5 },
  );
  const tieWinner = runtime.commands.get('cmd-tie');
  priorityTieWinner = tieWinner === undefined ? 'missing' : tieWinner.title;
  disposeTieFirst();
  disposeTieSecond();
  const tieAfterDispose = runtime.commands.get('cmd-tie');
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

  const disposeCommand = runtime.commands.register(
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
  const disposeWildcard = runtime.commands.intercept(
    '*',
    async (_ctx, next) => {
      wildcardCalls += 1;
      return await next();
    },
    { pluginId: 'p1', priority: 0 },
  );
  const disposeSpecific = runtime.commands.intercept(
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

  const result = await runtime.commands.execute('cmd-next');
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

  const disposeCommand = runtime.commands.register(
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
  const disposeInterceptor = runtime.commands.intercept('cmd-short', () => 'intercepted', {
    pluginId: 'p1',
    priority: 0,
  });
  const result = await runtime.commands.execute('cmd-short');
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

// Runtime isolation: commands/interceptors registered in one runtime are absent in another.
const isolatedRuntime = createClientRuntime();
const disposeIsolated = isolatedRuntime.commands.register({
  id: 'cmd-isolated',
  title: 'Isolated',
  handler: () => 'isolated',
});
const isolationSnapshot = {
  foreignMissing: runtime.commands.get('cmd-isolated') === undefined,
  ownPresent: isolatedRuntime.commands.get('cmd-isolated') !== undefined,
  foreignListMissing: runtime.commands.list().every((entry) => entry.id !== 'cmd-isolated'),
};
disposeIsolated();
isolatedRuntime.dispose();

export const commandRuntimeIsolationHolds = () =>
  isolationSnapshot.foreignMissing && isolationSnapshot.ownPresent && isolationSnapshot.foreignListMissing;
