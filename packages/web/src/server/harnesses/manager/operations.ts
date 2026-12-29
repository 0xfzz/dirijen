import type {
  HookedOperationResult,
  OperationPipelineOptions,
  PluginHookName,
  ServerHookPipeline,
} from '@dirijen/web-sdk/server';
import { runAfter, runBefore } from '@dirijen/web-sdk/server';

export interface HarnessOperationCoordinator {
  run<T>(adapterId: string, operation: () => Promise<T>): Promise<T>;
}

/** Independent FIFO lanes prevent one slow harness from stalling every other id. */
export function createHarnessOperationCoordinator(): HarnessOperationCoordinator {
  const tails = new Map<string, Promise<void>>();
  return {
    run<T>(adapterId: string, operation: () => Promise<T>): Promise<T> {
      const previous = tails.get(adapterId) ?? Promise.resolve();
      const attempt = previous.then(operation);
      const tail = attempt.then(
        () => undefined,
        () => undefined,
      );
      tails.set(adapterId, tail);
      void tail.then(() => {
        if (tails.get(adapterId) === tail) tails.delete(adapterId);
      });
      return attempt;
    },
  };
}

/**
 * Preserve `executeHookedOperation` semantics while committing the mutation and
 * its after-hook in one FIFO lane keyed by the hook-resolved adapter id. Before
 * hooks remain free to validate or rewrite IDs; after-hook completion cannot
 * overtake a newer mutation for the same harness.
 */
export async function executeSerializedHarnessOperation<
  TBefore extends Record<string, unknown> & { adapterId: string },
  TAfter extends Record<string, unknown>,
  TResult = TAfter,
>(
  coordinator: HarnessOperationCoordinator,
  opts: OperationPipelineOptions<TBefore, TAfter, TResult>,
): Promise<TAfter & HookedOperationResult<TResult, TAfter>> {
  const hooks: ServerHookPipeline | undefined = opts.hooks;
  const resolved =
    hooks === undefined
      ? opts.input
      : await runBefore(hooks, opts.beforeHook as PluginHookName, opts.input, {
          ...(opts.cancelError !== undefined ? { cancelError: opts.cancelError } : {}),
          ...(opts.defaultCancelReason !== undefined
            ? { defaultCancelReason: opts.defaultCancelReason }
            : {}),
        });
  return coordinator.run(resolved.adapterId, async () => {
    const { result, afterPayload } = await opts.run(resolved);
    const finalAfter =
      hooks === undefined
        ? afterPayload
        : await runAfter(hooks, opts.afterHook as PluginHookName, afterPayload);
    return { ...finalAfter, result, afterPayload: finalAfter };
  });
}
