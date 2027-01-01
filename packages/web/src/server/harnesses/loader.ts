/**
 * Harness module loading: contained resolution, cache-busted import, and the
 * ONE export convention every adapter package follows.
 *
 * The export convention (`createAdapter`, default factory, default value/array)
 * lives in `@dirijen/exec`'s shared adapter loader, so a harness that works in
 * the terminal works in the browser and vice versa.
 *
 * Everything is resolved through `realpath` and checked against the package root,
 * so a symlink cannot make the host import code from outside the harness it
 * claims to be. The `?rev=<mtime>` suffix is what makes hot-reload real: without
 * it, re-importing an edited wrapper returns the module the process already has.
 */

import { importAdapterModule, resolveAdapterExports } from '@dirijen/exec';
import { resolveContainedEntry } from '@dirijen/platform';
import type { AgentAdapter } from '@dirijen/protocol';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import type { DiscoveredHarness } from './discovery.ts';
import {
  formatHarnessLoadFailure,
  HarnessAmbiguousExportError,
  HarnessEntryEscapedError,
  HarnessExportMissingError,
  HarnessFactoryError,
  type HarnessLoadFailure,
  HarnessModuleImportError,
} from './errors.ts';

export { isAdapter, isExecSpec } from '@dirijen/exec';

export interface LoadedHarness {
  readonly adapter: AgentAdapter;
  /** Absolute path the module was imported from (already containment-checked). */
  readonly entryPath: string;
}

export class HarnessLoadError extends Error {
  readonly harnessId: string;

  constructor(harnessId: string, message: string) {
    super(message);
    this.name = 'HarnessLoadError';
    this.harnessId = harnessId;
  }
}

/**
 * Typed Effect loader for one harness.
 *
 * Returns a closed `HarnessLoadFailure` union for expected load/validation
 * failures while letting unexpected host defects propagate as `Die`.
 */
export function loadHarnessEffect(
  harness: DiscoveredHarness,
  settings: Record<string, unknown> = {},
): Effect.Effect<LoadedHarness, HarnessLoadFailure> {
  return Effect.gen(function* () {
    const entryPath = resolveContainedEntry(harness.root, harness.entryPath);
    if (entryPath === null) {
      return yield* Effect.fail(
        new HarnessEntryEscapedError({ harnessId: harness.id, entryPath: harness.entryPath }),
      );
    }

    const mod = yield* Effect.tryPromise({
      try: () => importAdapterModule(entryPath),
      catch: (cause) => new HarnessModuleImportError({ harnessId: harness.id, entryPath, cause }),
    });

    const resolved = yield* Effect.promise(() => resolveAdapterExports(mod, { settings }));
    if (!resolved.ok) {
      if (resolved.reason === 'factory-failed') {
        return yield* Effect.fail(new HarnessFactoryError({ harnessId: harness.id, cause: resolved.cause }));
      }
      return yield* Effect.fail(new HarnessExportMissingError({ harnessId: harness.id }));
    }

    const adapters = resolved.adapters;
    if (adapters.length > 1) {
      const match = adapters.find((candidate) => candidate.id === harness.id);
      if (match !== undefined) return { adapter: match, entryPath };
      return yield* Effect.fail(
        new HarnessAmbiguousExportError({
          harnessId: harness.id,
          candidateIds: adapters.map((candidate) => candidate.id),
        }),
      );
    }
    return { adapter: adapters[0] as AgentAdapter, entryPath };
  });
}

/**
 * Import one harness and produce its `AgentAdapter`.
 *
 * `settings` is the operator's configuration (`binary`, `extraArgs`, plus any
 * harness-specific keys its `settingsSchema` declared); it is passed straight to
 * `createAdapter`, which is why that factory takes a plain object.
 */
export async function loadHarness(
  harness: DiscoveredHarness,
  settings: Record<string, unknown> = {},
): Promise<LoadedHarness> {
  const exit = await Effect.runPromiseExit(loadHarnessEffect(harness, settings));
  if (Exit.isSuccess(exit)) return exit.value;
  const expected = Cause.findErrorOption(exit.cause);
  if (Option.isSome(expected)) {
    throw new HarnessLoadError(harness.id, formatHarnessLoadFailure(expected.value));
  }
  throw Cause.squash(exit.cause);
}
