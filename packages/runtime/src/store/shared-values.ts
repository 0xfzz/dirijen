/**
 * Lists that every session of a harness repeats (commands, models, options) are
 * stored once, compressed, under their hash.
 *
 * In the row the list is left empty and its hash noted beside it, so an older
 * Dirijen still reads the row and gets the list from the harness again.
 */
import { compressText, decompressText, sha256Hex } from '@dirijen/platform';
import { isRecord, type Session, type StreamItem } from '@dirijen/protocol';
import type { StoreDatabase } from './statements.ts';

/** Harness-reported lists. Launch configuration is never among them. */
const SHARED_KEYS = [
  'commands',
  'availableModels',
  'availableModes',
  'configOptions',
  'options',
  'models',
  'servers',
];
const REFS = '$shared';
/** Smaller lists cost less in the row than a reference to them. */
const MIN_SHARED_CHARS = 512;

export interface SharedValues {
  sessionJson(session: Session): string;
  itemJson(item: StreamItem): string;
  /** A stored row with its references filled back in. */
  expand(json: string): string;
  /** Drop values that no session or event refers to any more. */
  collectGarbage(): void;
}

/** `record` with its large lists moved out, or `record` itself when it has none. */
function detach<T extends object>(record: T, put: (json: string) => string): T {
  let out: Record<string, unknown> | undefined;
  const refs: Record<string, string> = {};
  for (const key of SHARED_KEYS) {
    const value = (record as Record<string, unknown>)[key];
    if (!Array.isArray(value)) continue;
    const json = JSON.stringify(value);
    if (json.length < MIN_SHARED_CHARS) continue;
    out ??= { ...(record as Record<string, unknown>) };
    out[key] = [];
    refs[key] = put(json);
  }
  if (out === undefined) return record;
  out[REFS] = refs;
  return out as T;
}

function attach(record: Record<string, unknown>, get: (hash: string) => string | undefined): void {
  const refs = record[REFS];
  if (!isRecord(refs)) return;
  for (const [key, hash] of Object.entries(refs)) {
    const json = typeof hash === 'string' ? get(hash) : undefined;
    if (json !== undefined) record[key] = JSON.parse(json);
  }
  delete record[REFS];
}

export function createSharedValues(database: StoreDatabase): SharedValues {
  const put = (json: string): string => {
    const hash = sha256Hex(json);
    database.statements.sharedPut?.run(hash, compressText(json));
    return hash;
  };
  const get = (hash: string): string | undefined => {
    const row = database.statements.sharedGet?.get(hash) as { data?: Uint8Array } | null | undefined;
    return row?.data === undefined ? undefined : decompressText(row.data);
  };
  const writable = (): boolean => database.statements.sharedPut !== null;

  return {
    sessionJson: (session) => JSON.stringify(writable() ? detach(session, put) : session),
    itemJson(item) {
      if (!writable()) return JSON.stringify(item);
      const event = detach(item.event, put);
      return JSON.stringify(event === item.event ? item : { ...item, event });
    },
    expand(json) {
      if (!json.includes(`"${REFS}"`)) return json;
      let row: unknown;
      try {
        row = JSON.parse(json);
      } catch {
        // Left for the row decoder to report.
        return json;
      }
      if (!isRecord(row)) return json;
      attach(row, get);
      if (isRecord(row['event'])) attach(row['event'], get);
      return JSON.stringify(row);
    },
    collectGarbage() {
      const { sharedReferrers, sharedHashes, sharedDelete } = database.statements;
      if (!sharedReferrers || !sharedHashes || !sharedDelete) return;
      const used = new Set<string>();
      for (const { data_json } of sharedReferrers.all() as Array<{ data_json: string }>) {
        for (const match of data_json.matchAll(/[0-9a-f]{64}/g)) used.add(match[0]);
      }
      for (const { hash } of sharedHashes.all() as Array<{ hash: string }>) {
        if (!used.has(hash)) sharedDelete.run(hash);
      }
    },
  };
}
