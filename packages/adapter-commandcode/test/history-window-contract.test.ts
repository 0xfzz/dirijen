import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, NativeHistoryPage } from '@dirijen/protocol/adapter';
import { foldCommandCodeTranscript, readCommandCodeHistory } from '../src/commandcode-history.ts';
import { commandCodeProjectsRoot } from '../src/commandcode-sessions.ts';

const line = (value: unknown): string => JSON.stringify(value);
const timestamp = '2026-01-01T00:00:00.000Z';

function message(
  id: string,
  parentId: string | null,
  role: string,
  content: unknown,
): Record<string, unknown> {
  return { type: 'message', id, parentId, timestamp, message: { role, content } };
}

async function readEveryPage(
  opts: Parameters<typeof readCommandCodeHistory>[0],
): Promise<NativeHistoryPage[]> {
  const pages: NativeHistoryPage[] = [];
  let cursor: string | undefined;
  for (let count = 0; count < 32; count += 1) {
    const page = await readCommandCodeHistory({ ...opts, ...(cursor === undefined ? {} : { cursor }) });
    pages.push(page);
    if (page.nextCursor === undefined) return pages;
    assert.notEqual(page.nextCursor, cursor);
    cursor = page.nextCursor;
  }
  assert.fail('history pagination did not terminate');
}

test('Command Code uses the active branch and keeps late pairing intact across page windows', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-commandcode-history-window-'));
  const nativeId = 'native-window';
  const transcript = [
    line({ type: 'session', version: 3, id: nativeId, timestamp, cwd: '/workspace' }),
    line(message('request-1', null, 'user', 'first request')),
    line(message('abandoned', 'request-1', 'assistant', [{ type: 'text', text: 'wrong branch' }])),
    line(
      message('answer-1', 'request-1', 'assistant', [
        { type: 'tool-call', toolCallId: 'call-late', toolName: 'read_file', input: { file_path: 'a.txt' } },
      ]),
    ),
    line(
      message('result-1', 'answer-1', 'tool', [
        { type: 'tool-result', toolCallId: 'call-late', output: { type: 'text', value: '2: late result' } },
      ]),
    ),
    line(message('request-2', 'result-1', 'user', 'second request')),
    line(message('answer-2', 'request-2', 'assistant', [{ type: 'text', text: 'second answer' }])),
  ].join('\n');
  const project = join(commandCodeProjectsRoot({ HOME: home }), 'project');
  const transcriptPath = join(project, `${nativeId}.jsonl`);
  try {
    await mkdir(project, { recursive: true });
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
    const expected = foldCommandCodeTranscript(transcript, nativeId);
    const pages = await readEveryPage({ nativeId, env: { HOME: home, USERPROFILE: home }, limit: 1, ctx });
    const actual = pages.reverse().flatMap((page) => page.messages);
    assert.deepEqual(actual, expected);
    assert.equal(streamed, pages.length * 2, 'each page needs one metadata pass and one bounded fold pass');
    assert.ok(actual.every((message) => message.at === Date.parse(timestamp)));
    assert.equal(JSON.stringify(actual).includes('wrong branch'), false);
    const tool = actual
      .flatMap((message) => message.blocks)
      .find((block) => block.type === 'tool_call' && block.id === 'call-late');
    assert.equal(tool?.type === 'tool_call' && tool.output, 'late result');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
