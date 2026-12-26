/**
 * Shared CLI parsing parity: count/line-range/JSON/view parsing is owned by
 * `src/cli/parsing.ts` and consumed by CLI commands, agent commands, and the
 * recall MCP adapter; native-history pagination and failures are reported.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Dirijen, Message } from '@dirijen/protocol';
import { parseArgs } from '../src/cli/args.ts';
import { type CliContext, COMMANDS } from '../src/cli/commands.ts';
import {
  loadNativeHistory,
  NATIVE_HISTORY_MAX_PAGES,
  NATIVE_HISTORY_PAGE_SIZE,
} from '../src/cli/native-history.ts';
import {
  parseAttentionKind,
  parseCount,
  parseJson,
  parseJsonObjectFlagValue,
  parseLineRange,
  parseViewKind,
  parseViewRequest,
  printJson,
  restPositionals,
} from '../src/cli/parsing.ts';
import { handleMcpMessage } from '../src/recall-mcp.ts';
import { fakeCliPorts } from './fake-cli-ports.ts';

const msg = (text: string, seq: number): Message => ({
  id: `m${seq}`,
  sessionId: 'ses_1',
  seq,
  at: seq,
  role: 'user',
  blocks: [{ type: 'text', text }],
});

test('parseCount rejects malformed, negative, fractional, and unsafe values with one message', () => {
  assert.equal(parseCount('limit', undefined), undefined);
  assert.equal(parseCount('limit', '0'), 0);
  assert.equal(parseCount('limit', '12'), 12);
  assert.equal(parseCount('limit', ' 7 '), 7);
  assert.equal(parseCount('limit', 3), 3);
  for (const bad of ['', ' ', '-1', '+1', '1.5', '12abc', '0x10', '1e2', '9007199254740993']) {
    assert.throws(() => parseCount('limit', bad), /--limit must be a non-negative integer, got/);
  }
  for (const bad of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => parseCount('limit', bad), /--limit must be a non-negative integer, got/);
  }
});

test('parseLineRange accepts a single line or ordered range and rejects malformed ranges', () => {
  assert.equal(parseLineRange(undefined), undefined);
  assert.deepEqual(parseLineRange('11'), { start: 11, end: 11 });
  assert.deepEqual(parseLineRange(' 10 - 20 '), { start: 10, end: 20 });
  for (const bad of ['', 'abc', '0', '10-5', '10-', '-10']) {
    assert.throws(() => parseLineRange(bad), /--lines must be a (line or range|positive line range)/);
  }
  assert.throws(() => parseLineRange('0', 'window'), /--window must be a positive line range \(got '0'\)/);
});

test('parseJson and parseJsonObjectFlagValue share one JSON parser and object contract', () => {
  const ok = parseJson('{"a":1}');
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.value, { a: 1 });
  const bad = parseJson('{bad');
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.ok(bad.error.length > 0);

  assert.equal(parseJsonObjectFlagValue(undefined, 'meta'), undefined);
  const object = parseJsonObjectFlagValue('{"a":1}', 'meta');
  assert.equal(object?.ok, true);
  if (object?.ok) assert.equal(object.value['a'], 1);
  for (const badRaw of ['{bad', '[]', 'null', '3', '"x"']) {
    const parsed = parseJsonObjectFlagValue(badRaw, 'meta');
    assert.equal(parsed?.ok, false);
    if (parsed && !parsed.ok) assert.ok(parsed.error.startsWith('--meta must be'));
  }
  const arrayErr = parseJsonObjectFlagValue('[]', 'meta');
  assert.equal(arrayErr?.ok, false);
  if (arrayErr && !arrayErr.ok) assert.equal(arrayErr.error, '--meta must be a JSON object');
});

test('parseViewRequest validates and forwards view/grep/lines/max-tokens with shared defaults', () => {
  assert.deepEqual(parseViewRequest({}), {
    hasViewFlags: false,
    view: 'brief',
    options: { view: 'brief' },
  });
  const queryOnly = parseViewRequest({ query: 'auth' });
  assert.equal(queryOnly.hasViewFlags, false);
  assert.equal(queryOnly.view, 'adaptive');
  assert.deepEqual(queryOnly.options, { view: 'adaptive', query: 'auth' });

  const grepView = parseViewRequest({ grep: 'token' });
  assert.equal(grepView.hasViewFlags, true);
  assert.equal(grepView.view, 'adaptive');
  assert.deepEqual(grepView.options, { view: 'adaptive', grep: 'token' });

  const full = parseViewRequest({
    view: 'full',
    grep: 'token',
    query: 'auth',
    lines: '3-5',
    maxTokens: '120',
  });
  assert.equal(full.hasViewFlags, true);
  assert.deepEqual(full.options, {
    view: 'full',
    grep: 'token',
    query: 'auth',
    lines: { start: 3, end: 5 },
    maxTokens: 120,
  });

  const contextual = parseViewRequest({
    view: 'full',
    lines: '3-5',
    contextLines: '2',
    cursor: 'chunk:1',
  });
  assert.equal(contextual.hasViewFlags, true);
  assert.deepEqual(contextual.options, {
    view: 'full',
    lines: { start: 3, end: 5 },
    contextLines: 2,
    cursor: 'chunk:1',
  });
  assert.equal(parseViewRequest({}, { fallbackView: 'full' }).view, 'full');
  assert.equal(parseViewKind('adaptive', 'brief'), 'adaptive');
  assert.equal(parseAttentionKind('permission'), 'permission');
  assert.throws(() => parseViewRequest({ view: 'xml' }), /--view must be one of/);
  assert.throws(() => parseViewRequest({ lines: '3-1' }), /--lines must be a positive line range/);
  assert.throws(
    () => parseViewRequest({ contextLines: '-1' }),
    /--context-lines must be a non-negative integer/,
  );
  assert.throws(() => parseViewRequest({ maxTokens: '-1' }), /--max-tokens must be a non-negative integer/);
  assert.throws(() => parseViewRequest({ maxTokens: 1.5 }), /--max-tokens must be a non-negative integer/);
  assert.throws(() => parseViewKind('xml', 'brief'), /--view must be one of/);
  assert.throws(() => parseAttentionKind('bogus'), /unknown attention kind/);
});

test('restPositionals and printJson are shared helpers', () => {
  const args = parseArgs(['recall', 'fix', 'auth', '--json']);
  assert.deepEqual(restPositionals(args, 0), ['fix', 'auth']);
  assert.deepEqual(restPositionals(args, 1), ['auth']);
  assert.deepEqual(restPositionals(args, 2), []);

  const lines: string[] = [];
  printJson({ out: (line) => lines.push(line) }, { a: 1, nested: { b: [2] } });
  assert.deepEqual(lines, [JSON.stringify({ a: 1, nested: { b: [2] } }, null, 2)]);
});

test('CLI and agent surfaces reject bad counts/ranges before opening a runtime', async () => {
  const neverOpen = (argv: readonly string[]): CliContext => ({
    ...fakeCliPorts(),
    args: parseArgs(argv),
    withRuntime: async () => {
      throw new Error('runtime must not open');
    },
  });
  assert.throws(
    () => COMMANDS['recall']!(neverOpen(['recall', 'q', '--limit', ''])),
    /--limit must be a non-negative integer/,
  );
  assert.throws(
    () => COMMANDS['recall']!(neverOpen(['recall', '--session', 's', '--lines', '0'])),
    /--lines must be a positive line range/,
  );
  assert.throws(
    () => COMMANDS['read']!(neverOpen(['read', 's', '--tail', '1e2'])),
    /--tail must be a non-negative integer/,
  );
  assert.throws(
    () => COMMANDS['read']!(neverOpen(['read', 's', '--view', 'bogus'])),
    /--view must be one of/,
  );

  // Agent commands share the same parser and error wording.
  const agentCtx = (argv: readonly string[]): CliContext => ({
    ...fakeCliPorts({
      env: { DIRIJEN_AGENT_ENDPOINT: 'tcp://broker:1', DIRIJEN_AGENT_TOKEN: 'tok' },
      coordClientFactory: () =>
        ({
          call: async () => [],
        }) as never,
    }),
    args: parseArgs(argv),
    withRuntime: async () => {},
  });
  await assert.rejects(
    () => COMMANDS['agent']!(agentCtx(['agent', 'state', 'list', '--limit', '1e2'])),
    /--limit must be a non-negative integer/,
  );
});

test('recall MCP validates view/lines/max-tokens/limit through the shared parser', async () => {
  const calls: Array<{ id: string; opts: unknown }> = [];
  const dirijen = {
    sessions: {
      search: async (query: unknown) => {
        calls.push({ id: 'search', opts: query });
        return [];
      },
      view: async (id: string, opts: unknown) => {
        calls.push({ id, opts });
        return { markdown: 'ok' };
      },
      list: async () => [],
    },
  } as unknown as Dirijen;

  const toolResult = async (id: number, name: string, args: Record<string, unknown>) => {
    const response = await handleMcpMessage(
      dirijen,
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    );
    assert.ok(response);
    return response['result'] as { content: Array<{ text: string }>; isError?: boolean };
  };

  const valid = await toolResult(1, 'recall_view', {
    sessionId: 'ses_1',
    lines: '3-5',
    maxTokens: 20,
  });
  assert.notEqual(valid.isError, true);
  assert.deepEqual(calls[0], {
    id: 'ses_1',
    opts: { view: 'full', lines: { start: 3, end: 5 }, maxTokens: 20 },
  });

  for (const [id, args, pattern] of [
    [2, { sessionId: 'ses_1', view: 'xml' }, /--view must be one of/],
    [3, { sessionId: 'ses_1', lines: '0' }, /--lines must be a positive line range/],
    [4, { sessionId: 'ses_1', maxTokens: -1 }, /--max-tokens must be a non-negative integer/],
    [5, { sessionId: 'ses_1', maxTokens: 1.5 }, /--max-tokens must be a non-negative integer/],
  ] as const) {
    const invalid = await toolResult(id, 'recall_view', args);
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0]?.text ?? '', pattern);
  }
  assert.equal(calls.length, 1, 'invalid recall_view calls never reach the session');

  const badLimit = await toolResult(6, 'recall_search', { query: 'auth', limit: -1 });
  assert.equal(badLimit.isError, true);
  assert.match(badLimit.content[0]?.text ?? '', /--limit must be a non-negative integer/);
  assert.equal(calls.length, 1, 'invalid recall_search calls never reach the session');
});

test('loadNativeHistory uses named pagination defaults and supports overrides/tail', async () => {
  assert.equal(NATIVE_HISTORY_PAGE_SIZE, 200);
  assert.equal(NATIVE_HISTORY_MAX_PAGES, 20);

  const pages: Record<string, { messages: Message[]; nextCursor?: string }> = {
    first: { messages: [msg('nine', 3), msg('ten', 4)], nextCursor: 'c1' },
    c1: { messages: [msg('one', 1), msg('two', 2)] },
  };
  const seen: Array<{ id: string; opts: unknown }> = [];
  const sessions = {
    nativeHistory: async (id: string, opts?: { cursor?: string; limit?: number }) => {
      seen.push({ id, opts });
      const key = opts?.cursor ?? 'first';
      return pages[key] as { messages: Message[]; nextCursor?: string };
    },
  } as unknown as Pick<Dirijen['sessions'], 'nativeHistory'>;

  const all = await loadNativeHistory(sessions, 'ses_1', { pageSize: 2, maxPages: 5 });
  assert.deepEqual(
    all.map((message) => message.id),
    ['m1', 'm2', 'm3', 'm4'],
  );
  assert.deepEqual(seen, [
    { id: 'ses_1', opts: { limit: 2 } },
    { id: 'ses_1', opts: { cursor: 'c1', limit: 2 } },
  ]);

  const tail = await loadNativeHistory(sessions, 'ses_1', { pageSize: 2, tail: 2 });
  assert.deepEqual(
    tail.map((message) => message.id),
    ['m3', 'm4'],
  );

  const capped: Array<unknown> = [];
  const endless = {
    nativeHistory: async (_id: string, opts?: { cursor?: string; limit?: number }) => {
      capped.push(opts);
      return { messages: [msg('x', capped.length)], nextCursor: `c${capped.length}` };
    },
  } as unknown as Pick<Dirijen['sessions'], 'nativeHistory'>;
  const limited = await loadNativeHistory(endless, 'ses_1', { pageSize: 1, maxPages: 2 });
  assert.equal(limited.length, 2);
  assert.equal(capped.length, 2);
});

test('loadNativeHistory reports failures through onError instead of swallowing them', async () => {
  const errors: unknown[] = [];
  const failing = {
    nativeHistory: async () => {
      throw new Error('native offline');
    },
  } as unknown as Pick<Dirijen['sessions'], 'nativeHistory'>;
  const messages = await loadNativeHistory(failing, 'ses_1', {
    onError: (error) => errors.push(error),
  });
  assert.deepEqual(messages, []);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /native offline/);

  // A later-page failure still returns earlier pages and reports the error.
  let call = 0;
  const partialErrors: unknown[] = [];
  const partial = {
    nativeHistory: async () => {
      call += 1;
      if (call === 1) return { messages: [msg('newest', 2)], nextCursor: 'c1' };
      throw new Error('page two failed');
    },
  } as unknown as Pick<Dirijen['sessions'], 'nativeHistory'>;
  const partialMessages = await loadNativeHistory(partial, 'ses_1', {
    onError: (error) => partialErrors.push(error),
  });
  assert.deepEqual(
    partialMessages.map((message) => message.id),
    ['m2'],
  );
  assert.equal(partialErrors.length, 1);
});

test('read reports native-history failures to stderr and still emits a valid transcript', async () => {
  const messages: string[] = [];
  const stderr: string[] = [];
  const observedLimits: Array<number | undefined> = [];
  const dirijen = {
    sessions: {
      messages: async () => [],
      nativeHistory: async (_id: string, opts?: { limit?: number }) => {
        observedLimits.push(opts?.limit);
        throw new Error('adapter offline');
      },
    },
  } as unknown as Dirijen;
  const ctx: CliContext = {
    ...fakeCliPorts({
      out: (line) => messages.push(line),
      stderr: (text) => stderr.push(text),
    }),
    args: parseArgs(['read', 'ses_1', '--format', 'json']),
    withRuntime: async (fn) => fn(dirijen),
  };
  await COMMANDS['read']!(ctx);
  assert.deepEqual(JSON.parse(messages.join('\n')), []);
  assert.deepEqual(observedLimits, [NATIVE_HISTORY_PAGE_SIZE]);
  assert.deepEqual(stderr, ["dirijen: native history unavailable for 'ses_1': adapter offline\n"]);
});
