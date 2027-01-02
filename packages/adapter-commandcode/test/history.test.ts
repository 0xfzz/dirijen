/** Native Command Code v3 session listing and transcript folding. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AdapterCtx } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import { foldCommandCodeTranscript, readCommandCodeHistory } from '../src/commandcode-history.ts';
import { normalizeCommandCodeEvent } from '../src/commandcode-normalize.ts';
import {
  commandCodeProjectsRoot,
  findCommandCodeSessionFile,
  listCommandCodeSessions,
  parseCommandCodeSessionHeader,
  parseCommandCodeSessionMeta,
} from '../src/commandcode-sessions.ts';
import { createFakeCtx } from './fake-ctx.ts';
import { fcParams } from './setup-fc.ts';

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:00:01.000Z';
const T2 = '2026-01-01T00:00:02.000Z';
const T3 = '2026-01-01T00:00:03.000Z';

function jline(value: unknown): string {
  return JSON.stringify(value);
}

function transcript(entries: unknown[], version = 3): string {
  return [
    jline({ type: 'session', version, id: 's-native', timestamp: T0, cwd: '/workspace' }),
    ...entries.map(jline),
  ].join('\n');
}

test('foldCommandCodeTranscript maps messages, reasoning, tool calls and results on the active branch', () => {
  const text = transcript([
    { type: 'label', id: 'l0', parentId: null, timestamp: T0, label: 'start' },
    {
      type: 'message',
      id: 'e1',
      parentId: null,
      timestamp: T0,
      message: { role: 'user', content: 'hello there' },
    },
    {
      type: 'message',
      id: 'abandoned',
      parentId: 'e1',
      timestamp: T0,
      message: { role: 'assistant', content: [{ type: 'text', text: 'abandoned branch' }] },
    },
    {
      type: 'message',
      id: 'e2',
      parentId: 'e1',
      timestamp: T1,
      model: 'acme/model-one',
      message: {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'let me check' },
          { type: 'text', text: 'Checking now' },
          { type: 'tool-call', toolCallId: 'call_1', toolName: 'shell_command', input: { command: 'ls' } },
        ],
      },
    },
    {
      type: 'message',
      id: 'e3',
      parentId: 'e2',
      timestamp: T2,
      message: {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'call_1',
            output: { type: 'text', value: 'listed files' },
          },
        ],
      },
    },
    {
      type: 'message',
      id: 'e4',
      parentId: 'e3',
      timestamp: T3,
      message: {
        role: 'user',
        content: [
          { type: 'image', image: 'data:image/png;base64,AAAA' },
          { type: 'text', text: 'what next?' },
        ],
      },
    },
  ]);

  const messages = foldCommandCodeTranscript(text, 's-native');
  assert.equal(messages.length, 3);
  assert.deepEqual(
    messages.map((message) => message.role),
    ['user', 'assistant', 'user'],
  );
  assert.deepEqual(messages[0]?.blocks, [{ type: 'text', text: 'hello there' }]);
  const assistant = messages[1];
  assert.ok(assistant?.blocks.some((block) => block.type === 'thinking' && block.text === 'let me check'));
  assert.ok(assistant?.blocks.some((block) => block.type === 'text' && block.text === 'Checking now'));
  const tool = assistant?.blocks.find((block) => block.type === 'tool_call');
  assert.ok(tool && tool.type === 'tool_call');
  assert.equal(tool.id, 'call_1');
  assert.equal(tool.name, 'shell_command');
  assert.equal(tool.status, 'ok');
  assert.equal(tool.output, 'listed files');
  assert.equal(assistant?.model, 'acme/model-one');
  assert.deepEqual(messages[2]?.blocks, [
    { type: 'text', text: '[image: artifact_0ff323f9.png]' },
    { type: 'text', text: 'what next?' },
  ]);
  assert.ok(messages.every((message) => message.sessionId === 's-native'));
  assert.ok(messages[0]!.seq < messages[1]!.seq && messages[1]!.seq < messages[2]!.seq);
  assert.ok(
    !messages.some((message) =>
      message.blocks.some((block) => block.type === 'text' && block.text === 'abandoned branch'),
    ),
  );
});

test('normalization strips injected noise, markup turns, prefixes, base64 and flags internal tools', () => {
  const text = transcript([
    {
      type: 'message',
      id: 'u0',
      parentId: null,
      timestamp: T0,
      message: { role: 'user', content: '<div class="empty">\n</div>' },
    },
    {
      type: 'message',
      id: 'u1',
      parentId: 'u0',
      timestamp: T1,
      message: {
        role: 'user',
        content:
          '<system-reminder>ignore</system-reminder>\n<local-command-stdout>hidden</local-command-stdout>\nwhy did token race? see data:image/png;base64,AAAA',
      },
    },
    {
      type: 'message',
      id: 'a1',
      parentId: 'u1',
      timestamp: T2,
      message: {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '<system-reminder>x</system-reminder>\nchecking' },
          { type: 'text', text: 'saw data:image/png;base64,AAAA' },
          { type: 'tool-call', toolCallId: 'call_1', toolName: 'read_file', input: { file_path: 'a.ts' } },
          { type: 'tool-call', toolCallId: 'call_2', toolName: 'todo_write', input: {} },
        ],
      },
    },
    {
      type: 'message',
      id: 't1',
      parentId: 'a1',
      timestamp: T3,
      message: {
        role: 'tool',
        content: [
          { type: 'tool-result', toolCallId: 'call_1', output: { type: 'text', value: '1: alpha\n2: beta' } },
          { type: 'tool-result', toolCallId: 'call_2', output: { type: 'text', value: 'updated' } },
        ],
      },
    },
  ]);
  const messages = foldCommandCodeTranscript(text, 's-native');
  assert.deepEqual(
    messages.map((message) => message.role),
    ['user', 'assistant'],
  );
  const userText = messages[0]?.blocks[0];
  assert.ok(userText?.type === 'text' && userText.text.includes('why did token race?'));
  assert.ok(userText?.type === 'text' && userText.text.includes('[image: artifact_'));
  assert.ok(userText?.type === 'text' && !userText.text.includes('AAAA'));
  assert.ok(userText?.type === 'text' && !userText.text.includes('hidden'));
  const assistant = messages[1];
  assert.ok(assistant);
  const thought = assistant.blocks.find((block) => block.type === 'thinking');
  assert.equal(thought?.type === 'thinking' ? thought.text : '', 'checking');
  const read = assistant.blocks.find((block) => block.type === 'tool_call' && block.id === 'call_1');
  assert.equal(read?.type === 'tool_call' && read.output, 'alpha\nbeta');
  const hidden = assistant.blocks.find((block) => block.type === 'tool_call' && block.id === 'call_2');
  assert.equal(hidden?.type === 'tool_call' && hidden.briefHidden, true);

  const projected = normalizeCommandCodeEvent({
    type: 'text.delta',
    text: '\u001b[31m<system-reminder>x</system-reminder>\nsafe data:image/png;base64,AAAA',
  });
  assert.equal(projected.type, 'text.delta');
  assert.ok(projected.type === 'text.delta' && projected.text.includes('safe'));
  assert.ok(projected.type === 'text.delta' && projected.text.includes('[image: artifact_'));
  const resultEvent = normalizeCommandCodeEvent({
    type: 'tool.result',
    id: 'call_1',
    name: 'read_file',
    status: 'ok',
    result: '1→alpha\n2\tbeta',
  });
  assert.equal(resultEvent.type === 'tool.result' ? resultEvent.result : undefined, 'alpha\nbeta');
  const shellEvent = normalizeCommandCodeEvent({
    type: 'tool.result',
    id: 'call_shell',
    name: 'shell',
    status: 'ok',
    result: '1→alpha\n2\tbeta',
  });
  assert.equal(shellEvent.type === 'tool.result' ? shellEvent.result : undefined, '1→alpha\n2\tbeta');
});

test('foldCommandCodeTranscript attaches error tool results and skips malformed lines and legacy versions', () => {
  const text = [
    jline({ type: 'session', version: 3, id: 's-native', timestamp: T0, cwd: '/workspace' }),
    'not valid json',
    jline({
      type: 'message',
      id: 'u1',
      parentId: null,
      timestamp: T0,
      message: { role: 'user', content: 'run' },
    }),
    jline({
      type: 'message',
      id: 'a1',
      parentId: 'u1',
      timestamp: T1,
      message: {
        role: 'assistant',
        content: [{ type: 'tool-call', toolCallId: 'c-fail', toolName: 'shell_command', input: {} }],
      },
    }),
    jline({
      type: 'message',
      id: 't1',
      parentId: 'a1',
      timestamp: T2,
      message: {
        role: 'tool',
        content: [
          { type: 'tool-result', toolCallId: 'c-fail', output: { type: 'error-text', value: 'nope' } },
        ],
      },
    }),
  ].join('\n');
  const messages = foldCommandCodeTranscript(text, 's-native');
  const tool = messages[1]?.blocks.find((block) => block.type === 'tool_call');
  assert.ok(tool && tool.type === 'tool_call');
  assert.equal(tool.status, 'failed');
  assert.equal(tool.output, 'nope');

  const legacy = transcript(
    [{ type: 'message', id: 'e1', parentId: null, timestamp: T0, message: { role: 'user', content: 'old' } }],
    2,
  );
  assert.deepEqual(foldCommandCodeTranscript(legacy, 's-native'), []);
  assert.deepEqual(foldCommandCodeTranscript('', 's-native'), []);
});

test('property: arbitrary transcript text never throws and keeps sequence order', async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), fc.string(), (payload, noise) => {
      const body = [jline({ type: 'session', version: 3, id: 's', timestamp: T0, cwd: '/workspace' })];
      if (typeof payload === 'string') body.push(payload);
      else body.push(jline(payload));
      body.push(noise);
      const messages = foldCommandCodeTranscript(body.join('\n'), 's');
      for (let index = 1; index < messages.length; index += 1) {
        assert.ok(messages[index - 1]!.seq <= messages[index]!.seq);
      }
      assert.ok(messages.every((message) => message.sessionId === 's'));
      assert.ok(messages.every((message) => message.blocks.length > 0));
    }),
    fcParams,
  );
});

test('header and meta parser helpers reject foreign shapes', () => {
  assert.deepEqual(
    parseCommandCodeSessionHeader(
      jline({ type: 'session', version: 3, id: 's1', cwd: '/workspace', timestamp: T0 }),
    ),
    { id: 's1', cwd: '/workspace', timestamp: T0 },
  );
  assert.equal(parseCommandCodeSessionHeader(jline({ type: 'session', version: 2, id: 's1' })), undefined);
  assert.equal(parseCommandCodeSessionHeader('{"type":"message"}'), undefined);
  assert.deepEqual(parseCommandCodeSessionMeta('{"title":"Chat","entrypoint":"interactive"}'), {
    title: 'Chat',
    entrypoint: 'interactive',
  });
  assert.equal(parseCommandCodeSessionMeta('{}'), undefined);
});

test('native session listing reads project folders, filters cwd, hides print sessions and finds history', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-commandcode-home-'));
  const workspace = join(home, 'workspace');
  const projects = commandCodeProjectsRoot({ HOME: home });
  const dirA = join(projects, 'project-a');
  const dirB = join(projects, 'project-b');
  try {
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });

    await writeFile(
      join(dirA, 's-one.jsonl'),
      [
        jline({ type: 'session', version: 3, id: 's-one', timestamp: T0, cwd: workspace }),
        jline({
          type: 'message',
          id: 'u1',
          parentId: null,
          timestamp: T1,
          message: { role: 'user', content: 'first prompt' },
        }),
      ].join('\n'),
      'utf8',
    );
    await writeFile(join(dirA, 's-one.meta.json'), JSON.stringify({ title: 'Workspace Chat' }), 'utf8');
    await writeFile(
      join(dirA, 's-print.jsonl'),
      jline({ type: 'session', version: 3, id: 's-print', timestamp: T0, cwd: workspace }),
      'utf8',
    );
    await writeFile(join(dirA, 's-print.meta.json'), JSON.stringify({ entrypoint: 'print' }), 'utf8');
    await writeFile(join(dirA, 's-one.checkpoints.jsonl'), '{}', 'utf8');
    await writeFile(join(dirA, 'broken.jsonl'), 'not json', 'utf8');
    await writeFile(
      join(dirA, 's-info.jsonl'),
      [
        jline({ type: 'session', version: 3, id: 's-info', timestamp: T0, cwd: workspace }),
        jline({ type: 'session_info', id: 'i1', parentId: null, timestamp: T2, name: 'Info title' }),
        jline({
          type: 'message',
          id: 'u2',
          parentId: 'i1',
          timestamp: T2,
          message: { role: 'user', content: 'hi' },
        }),
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      join(dirB, 's-other.jsonl'),
      jline({ type: 'session', version: 3, id: 's-other', timestamp: T0, cwd: join(home, 'other') }),
      'utf8',
    );

    const scoped = await listCommandCodeSessions({ cwd: workspace, env: { HOME: home } });
    assert.deepEqual(scoped.map((session) => session.nativeId).sort(), ['s-info', 's-one']);
    const one = scoped.find((session) => session.nativeId === 's-one');
    assert.equal(one?.title, 'Workspace Chat');
    assert.equal(one?.cwd, workspace);
    assert.equal(one?.updatedAt, Date.parse(T1));
    const info = scoped.find((session) => session.nativeId === 's-info');
    assert.equal(info?.title, 'Info title');

    const all = await listCommandCodeSessions({ env: { HOME: home } });
    assert.deepEqual(all.map((session) => session.nativeId).sort(), ['s-info', 's-one', 's-other']);

    const found = await findCommandCodeSessionFile('s-one', { cwd: workspace, env: { HOME: home } });
    assert.equal(found, join(dirA, 's-one.jsonl'));
    assert.equal(await findCommandCodeSessionFile('../s-one', { env: { HOME: home } }), undefined);
    assert.equal(await findCommandCodeSessionFile('missing', { env: { HOME: home } }), undefined);

    const page = await readCommandCodeHistory({
      nativeId: 's-one',
      cwd: workspace,
      env: { HOME: home },
      limit: 1,
    });
    assert.equal(page.messages.length, 1);
    assert.equal(page.messages[0]?.role, 'user');
    assert.equal(page.nextCursor, undefined);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('whitespace-only session_info names fall back to the first user prompt', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-commandcode-blank-info-'));
  const projects = commandCodeProjectsRoot({ HOME: home });
  const dir = join(projects, 'project-a');
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 's-blank.jsonl'),
      [
        jline({ type: 'session', version: 3, id: 's-blank', timestamp: T0, cwd: '/workspace' }),
        jline({ type: 'session_info', id: 'i1', parentId: null, timestamp: T1, name: '   ' }),
        jline({
          type: 'message',
          id: 'u1',
          parentId: 'i1',
          timestamp: T2,
          message: { role: 'user', content: 'fallback prompt' },
        }),
      ].join('\n'),
    );
    const listed = await listCommandCodeSessions({ env: { HOME: home } });
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.title, 'fallback prompt');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

function tracingCtx(base: AdapterCtx): {
  ctx: AdapterCtx;
  readFilePaths: string[];
  readLinesPaths: string[];
} {
  const readFilePaths: string[] = [];
  const readLinesPaths: string[] = [];
  const fs: AdapterCtx['fs'] = {
    ...base.fs,
    readFile: ((path: string, encoding?: 'utf8') => {
      readFilePaths.push(path);
      return encoding === undefined ? base.fs.readFile(path) : base.fs.readFile(path, encoding);
    }) as AdapterCtx['fs']['readFile'],
    readLines: (path) => {
      readLinesPaths.push(path);
      return base.fs.readLines(path);
    },
  };
  return { ctx: { ...base, fs }, readFilePaths, readLinesPaths };
}

test('session discovery and history stream transcript reads through readLines', async () => {
  const HOME = '/fake/home';
  const CWD = '/workspace';
  const transcriptPath = `${HOME}/.commandcode/projects/p1/s-stream.jsonl`;
  const transcript = [
    jline({ type: 'session', version: 3, id: 's-stream', timestamp: T0, cwd: CWD }),
    '',
    jline({ type: 'session_info', id: 'i1', parentId: null, timestamp: T1, name: 'Streamed title' }),
    jline({
      type: 'message',
      id: 'u1',
      parentId: 'i1',
      timestamp: T2,
      message: { role: 'user', content: 'hello from stream' },
    }),
    jline({
      type: 'message',
      id: 'a1',
      parentId: 'u1',
      timestamp: T3,
      message: { role: 'assistant', content: [{ type: 'text', text: 'streamed reply' }] },
    }),
  ].join('\n');
  const base = createFakeCtx({
    homeDir: HOME,
    env: { HOME },
    files: { [transcriptPath]: transcript },
  });
  const { ctx, readFilePaths, readLinesPaths } = tracingCtx(base);

  const listed = await listCommandCodeSessions({ cwd: CWD, env: { HOME }, ctx });
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.nativeId, 's-stream');
  assert.equal(listed[0]?.title, 'Streamed title');
  assert.equal(listed[0]?.updatedAt, Date.parse(T3));
  assert.ok(readLinesPaths.includes(transcriptPath));
  assert.equal(
    readFilePaths.some((path) => path === transcriptPath),
    false,
  );

  readFilePaths.length = 0;
  readLinesPaths.length = 0;
  const found = await findCommandCodeSessionFile('s-stream', { cwd: CWD, env: { HOME }, ctx });
  assert.equal(found, transcriptPath);
  assert.deepEqual(readLinesPaths, [transcriptPath]);
  assert.equal(readFilePaths.includes(transcriptPath), false);

  readFilePaths.length = 0;
  readLinesPaths.length = 0;
  const page = await readCommandCodeHistory({ nativeId: 's-stream', cwd: CWD, env: { HOME }, ctx });
  assert.deepEqual(page.messages, foldCommandCodeTranscript(transcript, 's-stream'));
  assert.ok(readLinesPaths.length >= 1);
  assert.ok(readLinesPaths.every((path) => path === transcriptPath));
  assert.equal(readFilePaths.includes(transcriptPath), false);
});
