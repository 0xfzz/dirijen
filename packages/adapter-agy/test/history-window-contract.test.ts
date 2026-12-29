import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openSqlDatabase, type SqlDriver } from '@dirijen/platform';
import type { Message } from '@dirijen/protocol/adapter';
import { type AgyStep, messagesFromSteps, readAgyHistory } from '../src/agy-history.ts';

const varint = (value: number): number[] => {
  const out: number[] = [];
  let remaining = value;
  while (remaining > 127) {
    out.push((remaining & 127) | 128);
    remaining = Math.floor(remaining / 128);
  }
  out.push(remaining);
  return out;
};
const field = (num: number, body: Uint8Array | string): number[] => {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return [...varint(num * 8 + 2), ...varint(bytes.length), ...bytes];
};
const pbBytes = (...parts: number[][]): Uint8Array => Uint8Array.from(parts.flat());
const numeric = (num: number, value: number): number[] => [...varint(num * 8), ...varint(value)];
const stamp = field(1, pbBytes(numeric(1, 100)));
const user = (idx: number, text: string): AgyStep => ({
  idx,
  type: 14,
  payload: pbBytes(field(5, pbBytes(stamp)), field(19, pbBytes(field(2, text)))),
});
const model = (idx: number, text: string, call?: { id: string; name: string }): AgyStep => ({
  idx,
  type: 15,
  payload: pbBytes(
    field(5, pbBytes(stamp)),
    field(
      20,
      pbBytes(
        field(1, text),
        ...(call ? [field(7, pbBytes(field(1, call.id), field(2, call.name), field(3, '{}')))] : []),
      ),
    ),
  ),
});
const result = (idx: number, id: string, output: string): AgyStep => ({
  idx,
  type: 132,
  payload: pbBytes(
    field(5, pbBytes(field(4, pbBytes(field(1, id))))),
    field(140, pbBytes(field(2, pbBytes(field(1, output))))),
  ),
});

test('agy pages native SQL backwards by complete turns without losing equal-time tool pairing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-agy-history-window-'));
  const nativeId = 'native-window';
  const appDataDir = join(root, 'app');
  const path = join(appDataDir, 'conversations', `${nativeId}.db`);
  const steps = [
    user(10, 'first request'),
    model(20, '', { id: 'call-late', name: 'read_file' }),
    result(30, 'call-late', 'late result'),
    model(40, 'first answer'),
    user(50, 'second request'),
    model(60, 'second answer'),
  ];
  const queries: string[] = [];
  const sqlDriver: SqlDriver = {
    open(file, opts) {
      const db = openSqlDatabase(file, opts);
      return {
        exec: (sql) => db.exec(sql),
        close: () => db.close(),
        prepare(sql) {
          queries.push(sql);
          return db.prepare(sql);
        },
      };
    },
  };
  try {
    await mkdir(join(appDataDir, 'conversations'), { recursive: true });
    const db = openSqlDatabase(path);
    db.exec('create table steps (idx integer primary key, step_type integer, step_payload blob)');
    const insert = db.prepare('insert into steps (idx, step_type, step_payload) values (?, ?, ?)');
    for (const step of steps) insert.run(step.idx, step.type, step.payload);
    db.close();

    const expected = messagesFromSteps(steps, nativeId);
    const pages: Message[][] = [];
    let cursor: string | undefined;
    for (let count = 0; count < 16; count += 1) {
      const page = await readAgyHistory({
        nativeId,
        appDataDir,
        env: { HOME: root, USERPROFILE: root },
        sqlDriver,
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      pages.push(page.messages);
      if (count === 0) assert.equal(page.messages.length, 2, 'a limit hint may round to one complete turn');
      if (page.nextCursor === undefined) break;
      assert.notEqual(page.nextCursor, cursor);
      cursor = page.nextCursor;
      if (count === 15) assert.fail('history pagination did not terminate');
    }
    const actual = pages.reverse().flat();
    assert.deepEqual(actual, expected);
    assert.ok(queries.some((sql) => /order by idx desc/i.test(sql) && /\blimit\b/i.test(sql)));
    assert.equal(
      queries.some((sql) => /order by idx\)?\s*$/i.test(sql.trim())),
      false,
    );
    assert.ok(actual.every((message) => message.at === 100_000));
    assert.ok(actual.every((message, index) => index === 0 || actual[index - 1]!.seq < message.seq));
    const tool = actual
      .flatMap((message) => message.blocks)
      .find((block) => block.type === 'tool_call' && block.id === 'call-late');
    assert.equal(tool?.type === 'tool_call' && tool.output, 'late result');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
