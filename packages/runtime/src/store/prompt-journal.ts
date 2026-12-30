/**
 * SQLite adapter for the prompt-queue journal (`core_queued_prompts` in the
 * shared `dirijen.db`). Rows are untrusted input: an unreadable one is logged
 * and discarded rather than failing the boot.
 */

import type { SqlDatabase } from '@dirijen/platform';
import { isRecord } from '@dirijen/protocol';
import type {
  JournaledPrompt,
  PromptQueueJournal,
  QueuedPromptEntry,
} from '../sessions/session/prompt-journal.ts';

export function encodeQueuedPrompt(entry: QueuedPromptEntry): string {
  return JSON.stringify({
    sessionId: entry.sessionId,
    text: entry.text,
    ...(entry.clientRequestId !== undefined ? { clientRequestId: entry.clientRequestId } : {}),
  });
}

export function decodeQueuedPrompt(raw: unknown): QueuedPromptEntry | undefined {
  if (typeof raw !== 'string') return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { sessionId, text, clientRequestId } = value;
  if (typeof sessionId !== 'string' || typeof text !== 'string') return undefined;
  return {
    sessionId,
    text,
    ...(typeof clientRequestId === 'string' ? { clientRequestId } : {}),
  };
}

export interface SqlPromptJournalOptions {
  /** The writable database, or `null` when the store is closed or read-only. */
  readonly database: () => SqlDatabase | null;
  readonly warn: (message: string) => void;
}

export function createSqlPromptJournal(opts: SqlPromptJournalOptions): PromptQueueJournal {
  const remove = (id: number): void => {
    opts.database()?.prepare('DELETE FROM core_queued_prompts WHERE id = ?').run(id);
  };
  return {
    add(entry) {
      const db = opts.database();
      if (db === null) return 0;
      const result = db
        .prepare('INSERT INTO core_queued_prompts (data_json) VALUES (?)')
        .run(encodeQueuedPrompt(entry));
      return Number(result.lastInsertRowid);
    },
    remove,
    list() {
      const rows = (opts
        .database()
        ?.prepare('SELECT id, data_json FROM core_queued_prompts ORDER BY id')
        .all() ?? []) as Array<{ id: number; data_json: unknown }>;
      const prompts: JournaledPrompt[] = [];
      for (const row of rows) {
        const entry = decodeQueuedPrompt(row.data_json);
        if (entry !== undefined) prompts.push({ ...entry, id: row.id });
        else {
          opts.warn(`discarding an unreadable queued prompt (row ${row.id})`);
          remove(row.id);
        }
      }
      return prompts;
    },
  };
}
