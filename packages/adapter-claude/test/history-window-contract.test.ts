import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, NativeHistoryPage } from '@dirijen/protocol/adapter';
import { foldTranscript, readClaudeHistory } from '../src/claude-history.ts';

const line = (value: unknown): string => JSON.stringify(value);

async function readEveryPage(opts: Parameters<typeof readClaudeHistory>[0]): Promise<NativeHistoryPage[]> {
  const pages: NativeHistoryPage[] = [];
  let cursor: string | undefined;
  for (let count = 0; count < 32; count += 1) {
    const page = await readClaudeHistory({ ...opts, ...(cursor === undefined ? {} : { cursor }) });
    pages.push(page);
    if (page.nextCursor === undefined) return pages;
    assert.notEqual(page.nextCursor, cursor, 'the history cursor must make backward progress');
    cursor = page.nextCursor;
  }
  assert.fail('history pagination did not terminate');
}

test('streamed history preserves full request/response folds at equal times and across cursor cuts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-claude-history-window-'));
  const nativeId = 'native-window';
  const timestamp = '2026-01-01T00:00:00.000Z';
  const transcript = [
    line({ type: 'user', timestamp, message: { role: 'user', content: 'first request' } }),
    line({
      type: 'assistant',
      timestamp,
      message: {
        id: 'assistant-1',
        content: [{ type: 'tool_use', id: 'call-late', name: 'Bash', input: {} }],
      },
    }),
    line({
      type: 'user',
      timestamp,
      message: { role: 'user', content: '<task-notification>background task progressed</task-notification>' },
    }),
    line({
      type: 'user',
      timestamp,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'call-late', content: 'late task output' }],
      },
    }),
    line({
      type: 'assistant',
      timestamp,
      message: { id: 'assistant-2', content: [{ type: 'text', text: 'first answer' }] },
    }),
    line({ type: 'user', timestamp, message: { role: 'user', content: 'second request' } }),
    line({
      type: 'assistant',
      timestamp,
      message: { id: 'assistant-3', content: [{ type: 'text', text: 'second answer' }] },
    }),
  ].join('\n');
  const transcriptPath = join(home, '.claude', 'projects', 'project', `${nativeId}.jsonl`);
  try {
    await mkdir(join(home, '.claude', 'projects', 'project'), { recursive: true });
    await writeFile(transcriptPath, transcript);
    const base = createCtx({ quiet: true });
    let streamed = 0;
    const ctx: AdapterCtx = {
      ...base,
      fs: {
        ...base.fs,
        readFile: ((path: string, encoding?: 'utf8') => {
          if (path === transcriptPath) throw new Error('the full transcript must not be loaded');
          return encoding === undefined ? base.fs.readFile(path) : base.fs.readFile(path, encoding);
        }) as AdapterCtx['fs']['readFile'],
        readLines: (path) => {
          if (path === transcriptPath) streamed += 1;
          return base.fs.readLines(path);
        },
      },
    };
    const expected = foldTranscript(transcript, nativeId);
    const pages = await readEveryPage({ nativeId, env: { HOME: home, USERPROFILE: home }, limit: 1, ctx });
    const actual = pages.reverse().flatMap((page) => page.messages);
    assert.deepEqual(actual, expected);
    assert.ok(streamed >= 1);
    assert.ok(expected.every((message) => message.at === Date.parse(timestamp)));
    assert.ok(actual.every((message, index) => index === 0 || actual[index - 1]!.seq < message.seq));
    const tool = actual
      .flatMap((message) => message.blocks)
      .find((block) => block.type === 'tool_call' && block.id === 'call-late');
    assert.equal(tool?.type === 'tool_call' && tool.output, 'late task output');
    assert.equal(tool?.type === 'tool_call' && tool.status, 'ok');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('the streamed history cap stays at 200 messages under the existing interface', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-claude-history-cap-'));
  const nativeId = 'native-cap';
  const transcript = Array.from({ length: 205 }, (_, index) =>
    line({ type: 'user', message: { role: 'user', content: `request ${index}` } }),
  ).join('\n');
  const project = join(home, '.claude', 'projects', 'project');
  try {
    await mkdir(project, { recursive: true });
    await writeFile(join(project, `${nativeId}.jsonl`), transcript);
    const page = await readClaudeHistory({ nativeId, env: { HOME: home, USERPROFILE: home }, limit: 1000 });
    assert.equal(page.messages.length, 200);
    assert.deepEqual(page.messages.at(-1)?.blocks[0], { type: 'text', text: 'request 204' });
    assert.ok(page.nextCursor !== undefined);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
