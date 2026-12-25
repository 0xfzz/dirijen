/**
 * Pure derived-entry metadata helpers (type-only imports so formal models can
 * import this module without pulling the platform/runtime graph).
 */
import type { DirijenAdapterManifest } from '@dirijen/web-sdk';
import type { HarnessEntry } from './shared.ts';

/** Manifest is derived from the discovered package when present, else plugin metadata. */
export function entryManifest(entry: HarnessEntry): DirijenAdapterManifest | null {
  return entry.discovered?.manifest ?? entry.pluginMeta?.manifest ?? null;
}

/** Version is derived from the discovered package when present, else plugin metadata. */
export function entryVersion(entry: HarnessEntry): string {
  return entry.discovered?.version ?? entry.pluginMeta?.version ?? '0.0.0';
}

/** Package root is derived from discovery, or plugin metadata for provided entries. */
export function entrySourcePath(entry: HarnessEntry): string {
  return entry.discovered?.root ?? entry.pluginMeta?.sourcePath ?? '';
}

/** The single persisted error field (`record.lastError`) is authoritative. */
export function entryError(entry: HarnessEntry): string | null {
  return entry.record.lastError;
}
