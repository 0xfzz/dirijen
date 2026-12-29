import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, NativeHistoryPage } from '@dirijen/protocol/adapter';
import { foldPiTranscript, readPiHistory } from '../src/pi-history.ts';

const line = (value: unknown): string => JSON.stringify(value);

async function readEveryPage(opts: Parameters<typeof readPiHistory>[0]): Promise<NativeHistoryPage[]> {
  const pages: NativeHistoryPage[] = [];
  let cursor: string | undefined;
  for (let count = 0; count < 32; count += 1) {
    const page = await readPiHistory({ ...opts, ...(cursor === undefined ? {} : { cursor }) });
    pages.push(page);
    if (page.nextCursor === undefined) return pages;
    assert.notEqual(page.nextCursor, cursor);
    cursor = page.nextCursor;
  }
  assert.fail('history pagination did not terminate');
}

test('Pi history streams stable native order and later tool results through page windows', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-pi-history-window-'));
  const root = join(home, 'sessions');
  const nativeId = 'native-window';
  const timestamp = 1_700_000_000_000;
  const transcript = [
    line({ type: 'message', timestamp, message: { role: 'user', timestamp, content: 'first request' } }),
    line({
      type: 'message',
      timestamp,
      message: {
        role: 'assistant',
        timestamp,
        content: [{ type: 'toolCall', id: 'call-late', name: 'read', arguments: { path: 'a.txt' } }],
      },
    }),
    line({
      type: 'message',
      timestamp,
      message: { role: 'toolResult', timestamp, toolCallId: 'call-late', content: 'late result' },
    }),
    line({ type: 'message', timestamp, message: { role: 'user', timestamp, content: 'second request' } }),
    line({
      type: 'message',
      timestamp,
      message: { role: 'assistant', timestamp, content: [{ type: 'text', text: 'second answer' }] },
    }),
  ].join('\n');
  const transcriptPath = join(root, 'project', `${nativeId}.jsonl`);
  try {
    await mkdir(join(root, 'project'), { recursive: true });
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
    const expected = foldPiTranscript(transcript, nativeId);
    const pages = await readEveryPage({
      nativeId,
      env: { PI_CODING_AGENT_SESSION_DIR: root },
      limit: 1,
      ctx,
    });
    const actual = pages.reverse().flatMap((page) => page.messages);
    assert.deepEqual(actual, expected);
    assert.equal(streamed, pages.length);
    assert.ok(actual.every((message) => message.at === timestamp));
    assert.ok(actual.every((message, index) => index === 0 || actual[index - 1]!.seq < message.seq));
    const tool = actual
      .flatMap((message) => message.blocks)
      .find((block) => block.type === 'tool_call' && block.id === 'call-late');
    assert.equal(tool?.type === 'tool_call' && tool.output, 'late result');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
