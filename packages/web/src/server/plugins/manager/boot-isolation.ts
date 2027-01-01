/**
 * Bounded, isolated boot of third-party plugin server modules.
 *
 * Each activation owns a child Scope. Registrations add idempotent disposers to
 * both the lifecycle manager (normal stop) and this scope (immediate rollback
 * on a failed/timed-out boot). A closed scope rejects late registrations from a
 * promise that outlived its timeout.
 */

import { errorMessage } from '@dirijen/protocol';
import type { PluginServerContext, PluginServerModule, ResolvedPlugin } from '@dirijen/web-sdk/server';
import { HttpError } from '@dirijen/web-sdk/server';
import * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import * as Scope from 'effect/Scope';
import type { CodeTrust } from '../../code-trust.ts';
import type { LogBuffer } from '../../log-buffer.ts';
import { type PluginBootHook, PluginBootHookError, PluginBootTimeoutError } from '../errors.ts';
import { loadPluginServerModule } from '../server-entry.ts';

export interface PluginBootIsolation {
  assertActivationOpen(pluginId: string): void;
  isActivationOpen(pluginId: string): boolean;
  registerFinalizer(pluginId: string, finalizer: () => void): void;
  loadServerModule(plugin: ResolvedPlugin): Promise<PluginServerModule | null>;
}

export function makeIdempotentDispose(dispose: () => void): () => void {
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    try {
      dispose();
    } catch {
      // Cleanup from a failed/timed-out third-party plugin is best-effort.
    }
  };
}

export function createPluginBootIsolation(options: {
  readonly logBuffer: LogBuffer;
  readonly timeoutMs: number;
  readonly trust: CodeTrust;
}): PluginBootIsolation {
  const activationStates = new Map<string, { open: boolean; scope: Scope.Closeable }>();

  const closeActivation = async (pluginId: string): Promise<void> => {
    const state = activationStates.get(pluginId);
    if (state === undefined) return;
    state.open = false;
    await Effect.runPromise(Scope.close(state.scope, Exit.void)).catch(() => undefined);
  };

  const isActivationOpen = (pluginId: string): boolean => activationStates.get(pluginId)?.open === true;

  const assertActivationOpen = (pluginId: string): void => {
    const state = activationStates.get(pluginId);
    if (state !== undefined && !state.open) {
      throw new HttpError(409, 'INVALID_STATE', `plugin '${pluginId}' is no longer booting`);
    }
  };

  /** Run one third-party boot stage in a bounded Effect and quarantine on failure. */
  const runTimedStage = async <A>(
    pluginId: string,
    hook: PluginBootHook,
    work: () => A | Promise<A>,
  ): Promise<A> => {
    const program = Effect.tryPromise({
      try: async () => await work(),
      catch: (cause) =>
        new PluginBootHookError({
          pluginId,
          hook,
          cause,
          message: `plugin '${pluginId}' ${hook} failed: ${errorMessage(cause)}`,
        }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(options.timeoutMs),
        orElse: () =>
          Effect.fail(
            new PluginBootTimeoutError({
              pluginId,
              hook,
              timeoutMs: options.timeoutMs,
              message: `plugin '${pluginId}' ${hook} timed out after ${options.timeoutMs}ms`,
            }),
          ),
      }),
    );
    const exit = await Effect.runPromiseExit(program);
    if (Exit.isSuccess(exit)) return exit.value;
    await closeActivation(pluginId);
    const expected = Cause.findErrorOption(exit.cause);
    if (Option.isSome(expected)) {
      const failure = expected.value;
      options.logBuffer.push({
        level: 'warn',
        source: 'web',
        message: `plugin '${pluginId}' ${hook} quarantined`,
        data: {
          reason: failure._tag,
          hook: failure.hook,
          ...(failure._tag === 'PluginBootTimeoutError' ? { timeoutMs: failure.timeoutMs } : {}),
        },
      });
      throw failure;
    }
    options.logBuffer.push({
      level: 'error',
      source: 'web',
      message: `plugin '${pluginId}' ${hook} crashed`,
      data: { cause: Cause.pretty(exit.cause) },
    });
    throw Cause.squash(exit.cause);
  };

  /** Import a plugin module and wrap its boot hooks in isolated, bounded Effects. */
  const loadServerModule = async (plugin: ResolvedPlugin): Promise<PluginServerModule | null> => {
    await closeActivation(plugin.id);
    const scope = await Effect.runPromise(Scope.make());
    activationStates.set(plugin.id, { open: true, scope });
    let module: PluginServerModule | null;
    try {
      // Also covers client-only plugins: their bundle runs with the user's browser session.
      await options.trust.assertTrusted(plugin.root);
      module = await runTimedStage(plugin.id, 'load', () => loadPluginServerModule(plugin));
    } catch (error) {
      await closeActivation(plugin.id);
      throw error;
    }
    if (module === null) {
      await closeActivation(plugin.id);
      return null;
    }

    const originalOnLoad = module.onLoad;
    const originalOnStart = module.onStart;
    const originalOnStop = module.onStop;
    return {
      ...(originalOnLoad
        ? {
            onLoad: (ctx: PluginServerContext) =>
              runTimedStage(plugin.id, 'onLoad', () => originalOnLoad.call(module, ctx)),
          }
        : {}),
      ...(originalOnStart
        ? {
            onStart: (ctx: PluginServerContext) =>
              runTimedStage(plugin.id, 'onStart', () => originalOnStart.call(module, ctx)),
          }
        : {}),
      onStop: async (ctx: PluginServerContext) => {
        try {
          if (originalOnStop) await originalOnStop.call(module, ctx);
        } finally {
          await closeActivation(plugin.id);
        }
      },
      ...(module.onSettingsChange ? { onSettingsChange: module.onSettingsChange } : {}),
    };
  };

  const registerFinalizer = (pluginId: string, finalizer: () => void): void => {
    const state = activationStates.get(pluginId);
    if (state !== undefined) {
      Effect.runSync(Scope.addFinalizer(state.scope, Effect.sync(finalizer)));
    }
  };

  return { assertActivationOpen, isActivationOpen, registerFinalizer, loadServerModule };
}
