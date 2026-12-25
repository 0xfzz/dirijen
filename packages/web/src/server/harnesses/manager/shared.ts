/**
 * Shared harness-manager entry types and small mappers.
 */
import type { FileSystem } from '@dirijen/platform/fs';
import type { AdapterSource, AgentAdapter, ProbeResult } from '@dirijen/protocol';
import type {
  AdapterIconUrls,
  AdapterInstallRequest,
  DirijenAdapterManifest,
  ManagedAdapterStatus,
} from '@dirijen/web-sdk';
import { HttpError } from '@dirijen/web-sdk/server';
import { type DiscoveredHarness, describeHarnessPath } from '../discovery.ts';
import { formatHarnessLoadFailure, type HarnessLoadFailure } from '../errors.ts';
import { classifyInstallSource } from '../installer.ts';
import type { HarnessStateRecord } from '../store.ts';

/** Metadata owned by a plugin-contributed entry (no discovered package root). */
export interface HarnessPluginMeta {
  readonly manifest: DirijenAdapterManifest | null;
  readonly version: string;
  readonly sourcePath: string;
}

/** One harness the manager is tracking, whether or not it loaded. */
export interface HarnessEntry {
  readonly id: string;
  source: AdapterSource;
  readonly origin: 'discovered' | 'plugin';
  readonly pluginId?: string;
  discovered?: DiscoveredHarness;
  iconUrls: AdapterIconUrls | null;
  /** Plugin-contributed metadata; discovered entries derive metadata from `discovered`. */
  pluginMeta?: HarnessPluginMeta | null;
  record: HarnessStateRecord;
  /** The live adapter, once it is registered with core. */
  adapter: AgentAdapter | null;
  /** A plugin-contributed adapter that needs no module load. */
  provided?: AgentAdapter;
  probe: ProbeResult | null;
}

export function defaultRecord(
  id: string,
  settings: Record<string, unknown> = {},
  now: () => number = Date.now,
): HarnessStateRecord {
  return {
    id,
    enabled: true,
    priority: 0,
    settings,
    packageSpec: null,
    lastError: null,
    updatedAt: now(),
  };
}

/** Compile-time exhaustive mapper from typed load failures to HTTP errors. */
export function harnessLoadFailureToHttp(failure: HarnessLoadFailure): HttpError {
  switch (failure._tag) {
    case 'HarnessEntryEscapedError':
    case 'HarnessModuleImportError':
    case 'HarnessFactoryError':
    case 'HarnessExportMissingError':
      return new HttpError(400, 'INVALID_BODY', formatHarnessLoadFailure(failure));
    case 'HarnessAmbiguousExportError':
      return new HttpError(409, 'INVALID_STATE', formatHarnessLoadFailure(failure));
  }
}

export interface EntrySnapshot {
  readonly discovered: DiscoveredHarness | undefined;
  readonly iconUrls: AdapterIconUrls | null;
  readonly pluginMeta: HarnessPluginMeta | null | undefined;
  readonly source: AdapterSource;
  readonly record: HarnessStateRecord;
  readonly probe: ProbeResult | null;
  readonly provided: AgentAdapter | undefined;
}

export async function resolveLocalHarness(
  request: AdapterInstallRequest,
  cwd: string,
  fs?: FileSystem,
): Promise<DiscoveredHarness> {
  const target = await classifyInstallSource(request.source, cwd, request.kind, fs);
  if (target.kind === 'package') {
    throw new HttpError(
      400,
      'INVALID_BODY',
      'preview needs a local directory or module file; install a package, then probe it',
    );
  }
  const discovered = await describeHarnessPath(target.path, 'user', undefined, fs);
  if (discovered === null) {
    throw new HttpError(
      400,
      'INVALID_BODY',
      `'${request.source}' is not a harness: no dirijen.adapter.json and no module entry`,
    );
  }
  return discovered;
}

export {
  adapterToggleResponse,
  type HarnessToggleAfterPayload,
  toggleResult,
  validateHarnessSettings,
} from './envelope.ts';

export function managedStatusOf(entry: HarnessEntry): ManagedAdapterStatus {
  if (entry.record.lastError !== null) return 'error';
  if (!entry.record.enabled) return 'disabled';
  return entry.adapter !== null ? 'active' : 'disabled';
}
