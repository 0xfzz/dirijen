/**
 * Transcript cleanup deletes data, so its invariant is checked over random
 * transcripts, unreadable harnesses, and a failure at any database step:
 * afterwards every old row is still in SQLite or in the harness transcript,
 * and the backup holds all of them. Synthetic fixtures only.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx, createDefaultSqlDriver, openSqlDatabase, type SqlDriver } from '@dirijen/platform';
import type { Message, Session } from '@dirijen/protocol';
import * as fc from 'fast-check';
import type { CleanupTranscript } from '../src/store/transcript-cleanup.ts';
import { missingFromTranscript, presentIn } from '../src/store/transcript-compare.ts';
import { createStore } from '../src/store.ts';
import { fcParams } from './setup-fc.ts';

const ctx = createCtx({ quiet: true });

const session = (id: string): Session => ({
  id,
  adapterId: 'adapter-a',
  parentSessionId: null,
  cwd: '/workspace/proj-a',
  title: `Session ${id}`,
  state: 'idle',
  nativeId: `native-${id}`,
  forkFrom: null,
  commands: [],
  availableModes: [],
  availableEfforts: [],
  createdAt: 1000,
  updatedAt: 1000,
  lastSeq: 0,
  pendingAttention: [],
  generation: 0,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
});

interface OldRow {
  readonly sessionId: string;
  readonly seq: number;
  readonly role: 'user' | 'assistant' | 'tool';
  readonly content: string;
  /** Whether the harness still has this text. */
  readonly inHarness: boolean;
}

type Harness = 'reads' | 'unreadable' | 'unsupported';

const message = (row: OldRow): Message => ({
  id: `msg_${row.sessionId}_${row.seq}`,
  sessionId: row.sessionId,
  seq: row.seq,
  at: row.seq,
  role: row.role === 'user' ? 'user' : 'assistant',
  blocks: [{ type: 'text', text: row.content }],
});

const words = fc.array(fc.constantFrom('alpha', 'beta', 'gamma', 'delta', "it's", '100%'), {
  minLength: 1,
  maxLength: 6,
});

const oldRows = fc
  .array(
    fc.record({
      sessionId: fc.constantFrom('s1', 's2', 's3'),
      role: fc.constantFrom('user' as const, 'assistant' as const, 'tool' as const),
      words,
      inHarness: fc.boolean(),
    }),
    { maxLength: 12 },
  )
  // A marker per row keeps one row's text from satisfying another's.
  .map((rows) =>
    rows.map(
      (row, index): OldRow => ({
        sessionId: row.sessionId,
        seq: index + 1,
        role: row.role,
        content: `row${index}. ${row.words.join(' ')} .end${index}`,
        inHarness: row.inHarness,
      }),
    ),
  );

async function legacyDatabase(rows: readonly OldRow[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-cleanup-'));
  const store = createStore(ctx, { dir });
  await store.load();
  for (const id of ['s1', 's2', 's3']) store.putSession(session(id));
  await store.close();
  const db = openSqlDatabase(join(dir, 'dirijen.db'));
  db.exec(`
    CREATE TABLE core_search_chunks (session_id TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, block_type TEXT, PRIMARY KEY (session_id, seq));
    CREATE VIRTUAL TABLE core_session_search USING fts5(session_id UNINDEXED, seq UNINDEXED,
      role UNINDEXED, title, cwd, body);
  `);
  const chunk = db.prepare('INSERT INTO core_search_chunks VALUES (?, ?, ?, ?, ?)');
  const index = db.prepare('INSERT INTO core_session_search VALUES (?, ?, ?, ?, ?, ?)');
  for (const row of rows) {
    chunk.run(row.sessionId, row.seq, row.role, row.content, row.role === 'tool' ? 'tool_result' : 'text');
    index.run(row.sessionId, row.seq, row.role, '', '', row.content);
  }
  db.close();
  return dir;
}

/** Fail the `failAt`th database write, as a crash or a full disk would. */
function failingDriver(failAt: number): SqlDriver {
  const base = createDefaultSqlDriver();
  let writes = 0;
  let armed = false;
  const step = (sql: string): void => {
    if (/VACUUM INTO/.test(sql)) armed = true;
    if (!armed) return;
    writes += 1;
    if (writes === failAt) throw new Error('simulated write failure');
  };
  return {
    open(path, opts) {
      const db = base.open(path, opts);
      return {
        exec: (sql) => {
          step(sql);
          db.exec(sql);
        },
        close: () => db.close(),
        prepare: (sql) => {
          const statement = db.prepare(sql);
          return {
            get: (...args) => statement.get(...args),
            all: (...args) => statement.all(...args),
            run: (...args) => {
              step(sql);
              return statement.run(...args);
            },
          };
        },
      };
    },
  };
}

const tableExists = (path: string, name: string): boolean => {
  const db = openSqlDatabase(path, { readonly: true });
  try {
    return db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(name) != null;
  } finally {
    db.close();
  }
};

const contents = (path: string, table: string): string[] => {
  if (!tableExists(path, table)) return [];
  const db = openSqlDatabase(path, { readonly: true });
  try {
    return (db.prepare(`SELECT content FROM ${table}`).all() as Array<{ content: string }>).map(
      (row) => row.content,
    );
  } finally {
    db.close();
  }
};

async function cleanup(
  dir: string,
  rows: readonly OldRow[],
  harness: Record<string, Harness>,
  sqlDriver?: SqlDriver,
): Promise<void> {
  const store = createStore(ctx, {
    dir,
    keepsText: () => false,
    ...(sqlDriver !== undefined ? { sqlDriver } : {}),
  });
  await store.load();
  try {
    await store.cleanupTranscripts?.(async ({ id }): Promise<CleanupTranscript> => {
      if (harness[id] === 'unsupported') return 'unsupported';
      if (harness[id] === 'unreadable') return undefined;
      return rows.filter((row) => row.sessionId === id && row.inHarness).map(message);
    });
  } finally {
    await store.close();
  }
}

function assertNothingLost(dir: string, rows: readonly OldRow[], harness: Record<string, Harness>): void {
  const path = join(dir, 'dirijen.db');
  const stored = new Set([...contents(path, 'core_kept_messages'), ...contents(path, 'core_search_chunks')]);
  for (const row of rows) {
    const readable = row.inHarness && harness[row.sessionId] === 'reads';
    assert.ok(stored.has(row.content) || readable, `lost: ${row.content}`);
  }
}

const harnesses: fc.Arbitrary<Record<string, Harness>> = fc.record({
  s1: fc.constantFrom<Harness>('reads', 'unreadable', 'unsupported'),
  s2: fc.constantFrom<Harness>('reads', 'unreadable', 'unsupported'),
  s3: fc.constantFrom<Harness>('reads', 'unreadable', 'unsupported'),
});

test('cleanup loses nothing, whatever the harness can read and wherever it fails', async () => {
  await fc.assert(
    fc.asyncProperty(oldRows, harnesses, fc.integer({ min: 1, max: 30 }), async (rows, harness, failAt) => {
      const dir = await legacyDatabase(rows);
      try {
        // A failed run, then the next start.
        await cleanup(dir, rows, harness, failingDriver(failAt)).catch(() => {});
        assertNothingLost(dir, rows, harness);
        await cleanup(dir, rows, harness);
        assertNothingLost(dir, rows, harness);

        const backups = (await readdir(dir)).filter((name) => /^dirijen\.db\.backup(-\d+)?$/.test(name));
        assert.ok(backups.length >= 1, 'a backup exists');
        const saved = new Set(contents(join(dir, backups.sort()[0] as string), 'core_search_chunks'));
        for (const row of rows) assert.ok(saved.has(row.content), 'the first backup holds every old row');

        const path = join(dir, 'dirijen.db');
        assert.equal(tableExists(path, 'core_session_search'), false, 'the duplicate index is gone');
        const blocked = rows.some((row) => harness[row.sessionId] === 'unreadable');
        assert.equal(tableExists(path, 'core_search_chunks'), blocked);
        // Rows the transcript has are not kept twice.
        const kept = new Set(contents(path, 'core_kept_messages'));
        for (const row of rows) {
          if (row.inHarness && harness[row.sessionId] === 'reads') assert.ok(!kept.has(row.content));
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }),
    { ...fcParams, numRuns: 40, plugins: [fc.interruptAfterTimeLimit(60_000, { failOnInterrupt: true })] },
  );
});

test('a transcript holds a row only when all of it is there', () => {
  const transcript: Message[] = [
    {
      id: 'm1',
      sessionId: 's1',
      seq: 1,
      at: 1,
      role: 'assistant',
      blocks: [
        { type: 'text', text: 'first half second half' },
        {
          type: 'tool_call',
          id: 't1',
          name: 'shell',
          status: 'ok',
          input: { command: 'ls', cwd: '/workspace' },
          result: 'done',
        },
      ],
    },
  ];
  const held = (role: string, content: string): boolean =>
    missingFromTranscript(
      [{ session_id: 's1', seq: 1, role, block_type: role === 'tool' ? 'tool_call' : 'text', content }],
      transcript,
    ).length === 0;
  assert.ok(held('assistant', 'first half\nsecond half'));
  assert.ok(!held('assistant', 'first half second half and more'));
  assert.ok(held('tool', 'shell\n{"cwd":"/workspace","command":"ls"}'));
  assert.ok(!held('tool', 'shell\n{"command":"rm -rf"}'));
  assert.ok(!held('tool', 'shell\nok\nsome other output'));
});

test('one pass finds exactly what separate substring searches would', async () => {
  // A small alphabet makes needles that share their first characters.
  const text = fc.string({ unit: fc.constantFrom('a', 'b', 'é'), maxLength: 200 });
  const cuts = fc.array(fc.tuple(fc.nat(200), fc.nat(60)), { maxLength: 8 });
  await fc.assert(
    fc.property(text, cuts, fc.array(text, { maxLength: 4 }), (body, slices, others) => {
      const needles = [
        ...slices.map(([from, length]) => body.slice(from, from + length)),
        ...slices.map(([from, length]) => `${body.slice(from, from + length)}b`),
        ...others,
      ];
      const present = presentIn(body, needles);
      for (const needle of needles) assert.equal(present.has(needle), body.includes(needle), needle);
    }),
    fcParams,
  );
});
