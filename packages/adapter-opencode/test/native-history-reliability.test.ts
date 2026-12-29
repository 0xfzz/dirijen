import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AdapterCtx, ByteStream, Child, NativeHistoryPage, SpawnOpts } from '@dirijen/protocol/adapter';
import { messagesFromExport, readOpencodeHistory } from '../src/opencode-history.ts';
import { createFakeCtx, fakeChild } from './fake-ctx.ts';

const NATIVE_ID = 'ses_native_window';
const encoder = new TextEncoder();

type OutputChunk = string | Uint8Array;

function childWithStdout(stdout: ByteStream, exitCode = 0, onStop?: () => void): Child {
  const child = fakeChild('', '', exitCode);
  return {
    ...child,
    stdout,
    stop: async () => {
      onStop?.();
      return exitCode;
    },
  };
}

function childFromChunks(chunks: readonly OutputChunk[], exitCode = 0): Child {
  return childWithStdout(
    (async function* () {
      for (const chunk of chunks) yield chunk;
    })(),
    exitCode,
  );
}

function historyContext(
  child: () => Child,
  onSpawn?: (cmd: string, args: string[], opts: SpawnOpts) => void,
): AdapterCtx {
  const base = createFakeCtx({
    spawn: (cmd, args, opts) => {
      onSpawn?.(cmd, args, opts);
      return child();
    },
  });
  return {
    ...base,
    fs: {
      ...base.fs,
      readFile: async () => {
        throw new Error('native export must not be loaded as a whole file');
      },
      open: async () => {
        throw new Error('native export must not be spooled to a file');
      },
      mkdtemp: async () => {
        throw new Error('native export must not create a temporary export');
      },
    },
  };
}

function splitBytes(bytes: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let size = 1;
  while (offset < bytes.byteLength) {
    chunks.push(bytes.subarray(offset, offset + size));
    offset += size;
    size = (size % 11) + 1;
  }
  return chunks;
}

async function readEveryPage(opts: Parameters<typeof readOpencodeHistory>[0]): Promise<NativeHistoryPage[]> {
  const pages: NativeHistoryPage[] = [];
  let cursor: string | undefined;
  for (let count = 0; count < 32; count += 1) {
    const page = await readOpencodeHistory({ ...opts, ...(cursor === undefined ? {} : { cursor }) });
    pages.push(page);
    if (page.nextCursor === undefined) return pages;
    assert.notEqual(page.nextCursor, cursor);
    cursor = page.nextCursor;
  }
  assert.fail('history pagination did not terminate');
}

test('native history parses split UTF-8 and whitespace through the injected spawn port', async () => {
  const doc = {
    info: { id: NATIVE_ID, futureField: { ignored: true } },
    messages: [
      { id: 'u1', time: { created: 5 }, type: 'user', text: '  hé𝄞\nrequest  ' },
      { id: 'a1', time: { created: 6 }, type: 'assistant', text: 'response 𝄞 é' },
    ],
  };
  const bytes = encoder.encode(JSON.stringify(doc, null, 2));
  let spawned: { cmd: string; args: string[]; opts: SpawnOpts } | undefined;
  const ctx = historyContext(
    () => childFromChunks(splitBytes(bytes)),
    (cmd, args, opts) => {
      spawned = { cmd, args, opts };
    },
  );
  const page = await readOpencodeHistory({
    nativeId: NATIVE_ID,
    ctx,
    env: { PUBLIC_SETTING: 'visible' },
  });
  assert.deepEqual(page.messages, messagesFromExport(doc, NATIVE_ID));
  assert.equal(spawned?.cmd, 'opencode');
  assert.deepEqual(spawned?.args, ['session', 'export', NATIVE_ID]);
  assert.deepEqual(spawned?.opts, { env: { PUBLIC_SETTING: 'visible' } });
});

test('native history pages preserve entries and late tool payloads across a one-message window', async () => {
  const doc = {
    messages: [
      { type: 'user', time: { created: 1 }, text: 'first request' },
      { type: 'system', time: { created: 2 }, text: 'ignored native notice' },
      { type: 'assistant', time: { created: 3 }, text: 'first response' },
      { type: 'user', time: { created: 4 }, text: 'second request' },
      {
        type: 'assistant',
        time: { created: 5 },
        model: { id: 'model', providerID: 'provider' },
        content: [
          { type: 'text', text: 'calling read' },
          {
            type: 'tool',
            id: 'call-late',
            name: 'read',
            state: {
              status: 'completed',
              input: { filePath: '/workspace/late.txt', futureOption: { nested: ['kept', 1] } },
              output: 'late result',
              futureStateField: 'preserved for the existing fold to ignore',
            },
          },
        ],
      },
    ],
  };
  const raw = JSON.stringify(doc, null, 2);
  const ctx = historyContext(() => childFromChunks([raw]));
  const pages = await readEveryPage({ nativeId: NATIVE_ID, ctx, limit: 1 });
  const actual = pages.reverse().flatMap((page) => page.messages);
  assert.deepEqual(actual, messagesFromExport(doc, NATIVE_ID));
  const tool = actual
    .flatMap((message) => message.blocks)
    .find((block) => block.type === 'tool_call' && block.id === 'call-late');
  assert.equal(tool?.type === 'tool_call' && tool.output, 'late result');
  assert.deepEqual(tool?.type === 'tool_call' && tool.input, {
    filePath: '/workspace/late.txt',
    futureOption: { nested: ['kept', 1] },
  });
});

test('native history holds a two-message window while streaming over eight MiB', async () => {
  const messageCount = 4096;
  const padding = 'x'.repeat(2048);
  let exportedBytes = 0;
  const stdout = async function* () {
    const write = (text: string): Uint8Array => {
      const bytes = encoder.encode(text);
      exportedBytes += bytes.byteLength;
      return bytes;
    };
    yield write('{\n "info": {"id": "ses_native_window"},\n "messages": [\n');
    for (let index = 0; index < messageCount; index += 1) {
      if (index > 0) yield write(',\n');
      yield write(
        JSON.stringify({
          id: `msg_${index}`,
          type: 'user',
          time: { created: index },
          text: `${index}:${padding}`,
        }),
      );
    }
    yield write('\n ]\n}\n');
  };
  const ctx = historyContext(() => childWithStdout(stdout()));
  const page = await readOpencodeHistory({ nativeId: NATIVE_ID, ctx, limit: 2 });
  assert.ok(exportedBytes > 8 * 1024 * 1024);
  assert.deepEqual(
    page.messages.map((message) => message.id),
    ['native_4094', 'native_4095'],
  );
  assert.equal(page.nextCursor, '4094');
  assert.equal(page.messages.length, 2);
  assert.ok(encoder.encode(JSON.stringify(page)).byteLength < 64 * 1024);
});

test('native history never returns a partial page after malformed, duplicate, or failed exports', async () => {
  const malformed = [
    '{"messages":[{"type":"user","text":"partial"}]} trailing',
    '{"messages":[{"type":"user","text":"partial"}',
  ];
  for (const raw of malformed) {
    const ctx = historyContext(() => childFromChunks([raw]));
    await assert.rejects(readOpencodeHistory({ nativeId: NATIVE_ID, ctx }));
  }

  const duplicate =
    '{"messages":[{"type":"user","text":"first"}],"messages":[{"type":"user","text":"second"}]}';
  await assert.rejects(
    readOpencodeHistory({
      nativeId: NATIVE_ID,
      ctx: historyContext(() => childFromChunks([duplicate])),
    }),
    /duplicate root "messages" fields/,
  );
  await assert.rejects(
    readOpencodeHistory({
      nativeId: NATIVE_ID,
      ctx: historyContext(() => childFromChunks(['{"messages":{"0":{"type":"user","text":"wrong shape"}}}'])),
    }),
    /"messages" must be an array/,
  );
  await assert.rejects(
    readOpencodeHistory({
      nativeId: NATIVE_ID,
      ctx: historyContext(() => childFromChunks(['{"messages":[{"type":"user","text":"partial"}'], 17)),
    }),
    /exit status 17/,
  );
});

test('native history distinguishes an invalid id from a failed unreadable export', async () => {
  let spawns = 0;
  const ctx = historyContext(() => {
    spawns += 1;
    return childFromChunks([''], 1);
  });
  assert.deepEqual(await readOpencodeHistory({ nativeId: '../invalid', ctx }), { messages: [] });
  assert.equal(spawns, 0);
  await assert.rejects(readOpencodeHistory({ nativeId: NATIVE_ID, ctx }), /exit status 1/);
  assert.equal(spawns, 1);
});

test('native history rejects one oversized scalar even when the host yields it in one chunk', async () => {
  const oversized = `{"messages":[{"type":"user","text":"${'x'.repeat(8 * 1024 * 1024 + 16 * 1024)}"}]}`;
  let stopCalls = 0;
  const ctx = historyContext(() =>
    childWithStdout(
      (async function* () {
        yield oversized;
      })(),
      0,
      () => {
        stopCalls += 1;
      },
    ),
  );
  await assert.rejects(readOpencodeHistory({ nativeId: NATIVE_ID, ctx }), /maxPackedLength/);
  assert.ok(stopCalls > 0);
});
