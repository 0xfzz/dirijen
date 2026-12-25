/**
 * Envelope validation and the fail-closed clear-epoch registry shared by all
 * offline cache instances in this process.
 */

import { isRecord } from '@dirijen/web-sdk';
import { STORAGE_KEYS } from '../storage-keys.ts';

export interface ParsedEnvelope {
  readonly v: unknown;
  readonly scope: unknown;
  readonly savedAt: unknown;
  readonly data: unknown;
}

export function parseEnvelope(raw: string): ParsedEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    return {
      v: parsed['v'],
      scope: parsed['scope'],
      savedAt: parsed['savedAt'],
      data: parsed['data'],
    };
  } catch {
    return null;
  }
}

/** True when a raw stored value is a well-formed envelope for this version+scope. */
export function isCurrentEnvelope(raw: string, version: number, scope: string): boolean {
  const parsed = parseEnvelope(raw);
  return parsed !== null && parsed.v === version && parsed.scope === scope;
}

/** Persisted `savedAt` of a raw envelope, when present and well-formed. */
export function envelopeSavedAt(raw: string): number | undefined {
  const parsed = parseEnvelope(raw);
  return parsed !== null && typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt)
    ? parsed.savedAt
    : undefined;
}

/**
 * Fail-closed clear epochs, keyed by base scope. A clear that cannot prove
 * every persisted row for its scope was deleted bumps the epoch: the old
 * effective scope becomes unreachable for every instance in this process
 * (see {@link OfflineCache.#syncEpochFromRegistry}), and the bump is also
 * persisted as a marker row so a fresh instance after reload adopts it
 * instead of resurrecting the old rows. Epoch 0 keeps the legacy
 * `<scope>:<key>` layout; epochs >= 1 use `<scope>#<epoch>:<key>`.
 */
const invalidatedEpochs = new Map<string, number>();
export const EPOCH_MARKER_PREFIX = STORAGE_KEYS.offlineEpochPrefix;

export function epochFloorForScope(scope: string): number {
  return invalidatedEpochs.get(scope) ?? 0;
}

export function recordInvalidatedEpoch(scope: string, epoch: number): void {
  invalidatedEpochs.set(scope, epoch);
}

export function parseEpochMarker(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const epoch = Number(trimmed);
  return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : null;
}
