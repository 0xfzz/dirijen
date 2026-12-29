/**
 * Pure host-descriptor shape validation split from `host.ts` so the descriptor
 * contract can be model-checked without `node:fs`/`node:crypto`.
 */

export interface CoordHostDescriptor {
  readonly version: 1;
  readonly pid: number;
  /** Identity of `pid` when the descriptor was written; absent on older hosts. */
  readonly startId?: string;
  readonly mode: 'web' | 'daemon';
  readonly transport: 'unix' | 'pipe' | 'tcp';
  readonly endpoint: string;
  readonly startedAt: number;
  readonly webUrl?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Validate a parsed `coord-host.json` value; malformed descriptors yield null. */
export function parseCoordHostDescriptor(parsed: unknown): CoordHostDescriptor | null {
  const record = asRecord(parsed);
  if (record === null) return null;
  const version = record['version'];
  const pid = record['pid'];
  const mode = record['mode'];
  const transport = record['transport'];
  const endpoint = record['endpoint'];
  const startedAt = record['startedAt'];
  const webUrl = record['webUrl'];
  const startId = record['startId'];
  if (version !== 1 || typeof pid !== 'number') return null;
  if (mode !== 'web' && mode !== 'daemon') return null;
  if (transport !== 'unix' && transport !== 'pipe' && transport !== 'tcp') return null;
  if (typeof endpoint !== 'string' || typeof startedAt !== 'number') return null;
  return {
    version: 1,
    pid,
    ...(typeof startId === 'string' ? { startId } : {}),
    mode,
    transport,
    endpoint,
    startedAt,
    ...(typeof webUrl === 'string' ? { webUrl } : {}),
  };
}
