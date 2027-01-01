/**
 * Leaf tagged-error definitions for harness discovery, loading, and installation.
 *
 * Kept dependency-free of other harness modules so `suspicious/noImportCycles`
 * stays clean and error matching remains exhaustive at manager/HTTP edges.
 */

import { errorMessage } from '@dirijen/protocol';
import * as Data from 'effect/Data';

export class ManifestReadError extends Data.TaggedError('ManifestReadError')<{
  readonly path: string;
  readonly cause: unknown;
}> {}

export class ManifestParseError extends Data.TaggedError('ManifestParseError')<{
  readonly path: string;
  readonly cause: unknown;
}> {}

export class ManifestSchemaError extends Data.TaggedError('ManifestSchemaError')<{
  readonly path: string;
  readonly reason: string;
}> {}

export class EntryMissingError extends Data.TaggedError('EntryMissingError')<{
  readonly root: string;
}> {}

export type HarnessDiscoveryFailure =
  | ManifestReadError
  | ManifestParseError
  | ManifestSchemaError
  | EntryMissingError;

export class HarnessEntryEscapedError extends Data.TaggedError('HarnessEntryEscapedError')<{
  readonly harnessId: string;
  readonly entryPath: string;
}> {}

export class HarnessModuleImportError extends Data.TaggedError('HarnessModuleImportError')<{
  readonly harnessId: string;
  readonly entryPath: string;
  readonly cause: unknown;
}> {}

export class HarnessFactoryError extends Data.TaggedError('HarnessFactoryError')<{
  readonly harnessId: string;
  readonly cause: unknown;
}> {}

export class HarnessExportMissingError extends Data.TaggedError('HarnessExportMissingError')<{
  readonly harnessId: string;
}> {}

export class HarnessAmbiguousExportError extends Data.TaggedError('HarnessAmbiguousExportError')<{
  readonly harnessId: string;
  readonly candidateIds: readonly string[];
}> {}

export type HarnessLoadFailure =
  | HarnessEntryEscapedError
  | HarnessModuleImportError
  | HarnessFactoryError
  | HarnessExportMissingError
  | HarnessAmbiguousExportError;

export class HarnessRegisterError extends Data.TaggedError('HarnessRegisterError')<{
  readonly harnessId: string;
  readonly cause: unknown;
}> {}

export class HarnessUntrustedError extends Data.TaggedError('HarnessUntrustedError')<{
  readonly harnessId: string;
  readonly cause: unknown;
}> {}

export type HarnessActivationFailure = HarnessLoadFailure | HarnessRegisterError | HarnessUntrustedError;

/** Format a human-readable message for any `HarnessLoadFailure` variant. */
export function formatHarnessLoadFailure(error: HarnessLoadFailure): string {
  switch (error._tag) {
    case 'HarnessEntryEscapedError':
      return `'${error.harnessId}' entry is missing or escapes its package root`;
    case 'HarnessModuleImportError':
      return errorMessage(error.cause);
    case 'HarnessFactoryError':
      return errorMessage(error.cause);
    case 'HarnessExportMissingError':
      return `'${error.harnessId}' exports no adapter: expected createAdapter(), or a default adapter / exec spec`;
    case 'HarnessAmbiguousExportError':
      return `'${error.harnessId}' exports ${error.candidateIds.length} adapters (${error.candidateIds.join(', ')}); none matches the manifest id`;
  }
}

/** Format a human-readable message for any activation failure variant. */
export function formatHarnessActivationFailure(error: HarnessActivationFailure): string {
  switch (error._tag) {
    case 'HarnessRegisterError':
    case 'HarnessUntrustedError':
      return errorMessage(error.cause);
    default:
      return formatHarnessLoadFailure(error);
  }
}

/** Format a human-readable diagnostic for any `HarnessDiscoveryFailure` variant. */
export function formatHarnessDiscoveryFailure(error: HarnessDiscoveryFailure): string {
  switch (error._tag) {
    case 'ManifestReadError':
      return `failed to read '${error.path}': ${errorMessage(error.cause)}`;
    case 'ManifestParseError':
      return `invalid JSON in '${error.path}': ${errorMessage(error.cause)}`;
    case 'ManifestSchemaError':
      return `invalid adapter manifest at '${error.path}': ${error.reason}`;
    case 'EntryMissingError':
      return `no loadable adapter entry found under '${error.root}'`;
  }
}
