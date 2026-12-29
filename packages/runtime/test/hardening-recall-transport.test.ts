import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, Session, SessionView, SessionViewOptions } from '@dirijen/protocol';
import { ingestToolEvent } from '../src/media.ts';
import { createGather } from '../src/recall/gather.ts';
import { DEFAULT_REDACTOR } from '../src/redact.ts';
import { buildSessionView, createTranscriptCompiler } from '../src/views/compiler.ts';
import { buildTranscriptIr } from '../src/views/ir.ts';
import { compileSafePattern } from '../src/views/lower.ts';
import { sanitizeMediaValue } from '../src/views/normalize.ts';

function sessionOf(id: string): Session {
  return {
    id,
    adapterId: 'synthetic-adapter',
    parentSessionId: null,
    cwd: '/workspace',
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 0,
    updatedAt: 0,
    lastSeq: 1,
    pendingAttention: [],
    generation: 0,
    preAuthorized: true,
    onNoAnswer: 'deny',
    preAuthorize: null,
  };
}

function longView(session: Session, markdown: string): SessionView {
  return {
    sessionId: session.id,
    view: 'adaptive',
    source: 'dirijen-log',
    projectionHeadSeq: 1,
    markdown,
    lines: markdown.split('\n'),
    pointers: [],
    totalLines: markdown.split('\n').length,
    tokens: 10_000,
    truncated: false,
    redactionCount: 0,
  };
}

test('compaction recovery preserves redaction through initial views and budget recompilation', async () => {
  const session = sessionOf('ses_redact_flags');
  const messages: Message[] = [
    {
      id: 'm1',
      sessionId: session.id,
      seq: 1,
      at: 0,
      role: 'assistant',
      blocks: [{ type: 'text', text: 'needle '.repeat(100) }],
    },
  ];
  const viewOptions: SessionViewOptions[] = [];
  const compileOptions: Array<{ redact?: boolean } | undefined> = [];
  const gather = createGather({
    deps: {
      listSessions: () => [session],
      getSession: () => session,
      searchStore: () => [],
      projectedMessages: () => messages,
      headSeq: () => 1,
      loadNative: async () => undefined,
      now: () => 0,
      redactor: DEFAULT_REDACTOR,
    },
    viewFor: async (_target, opts) => {
      viewOptions.push(opts ?? {});
      return longView(session, 'needle budget content');
    },
    compileFor: async (_target, opts) => {
      compileOptions.push(opts);
      return buildTranscriptIr({
        sessionId: session.id,
        messages,
        projectionHeadSeq: 1,
        source: 'dirijen-log',
        ...(opts?.redact !== undefined ? { redact: opts.redact } : {}),
      });
    },
    detectCompaction: async () => true,
    search: async () => [],
  });

  await gather({ session, query: 'needle recovery', config: { redact: false }, autoSearch: false });
  assert.ok(viewOptions.length >= 1);
  assert.ok(compileOptions.length >= 1);
  for (const opts of viewOptions) assert.equal(opts.redact, false);
  for (const opts of compileOptions) assert.equal(opts?.redact, false);
});

test('compiled cache identity retains the redaction mode without rehash changes', () => {
  const compiler = createTranscriptCompiler();
  const input = {
    sessionId: 'ses_cache_flags',
    messages: [
      {
        id: 'm-cache',
        sessionId: 'ses_cache_flags',
        seq: 1,
        at: 0,
        role: 'user',
        blocks: [{ type: 'text', text: 'password=synthetic-secret' }],
      },
    ] satisfies Message[],
    projectionHeadSeq: 1,
    source: 'dirijen-log' as const,
  };
  const plain = compiler.compile({ ...input, redact: false });
  const redacted = compiler.compile({ ...input, redact: true });
  assert.notEqual(plain, redacted);
  assert.equal(compiler.compile({ ...input, redact: false }), plain);
  assert.equal(compiler.compile({ ...input, redact: true }), redacted);
  assert.equal(plain.redactionCount, 0);
  assert.equal(redacted.redactionCount, 1);
  assert.equal(buildSessionView(redacted, { view: 'full' }).redactionCount, 1);
});

test('invalid regex syntax falls back to literal matching without weakening other guards', () => {
  const fallback = compileSafePattern('[literal');
  assert.equal(fallback.test('prefix [literal suffix'), true);
  assert.equal(fallback.test('prefix literal suffix'), false);
  assert.throws(() => compileSafePattern(''), /search pattern is empty/);
  assert.throws(() => compileSafePattern('(a+)+$'), /unsafe nested quantifiers/);
  assert.throws(() => compileSafePattern('a'.repeat(501)), /exceeds 500 characters/);
});

test('media sanitizers bound cyclic recursion before descending at the existing depth limit', async () => {
  const cyclic: Record<string, unknown> = { name: 'cycle' };
  cyclic['self'] = cyclic;
  const normalized = sanitizeMediaValue(cyclic) as Record<string, unknown>;
  let current: unknown = normalized;
  for (let depth = 0; depth < 50 && current !== '[truncated]'; depth += 1) {
    if (typeof current !== 'object' || current === null) break;
    current = (current as Record<string, unknown>)['self'];
  }
  assert.equal(current, '[truncated]');
  assert.deepEqual(sanitizeMediaValue(cyclic), sanitizeMediaValue(cyclic));

  const event = await ingestToolEvent(
    { type: 'tool.call', id: 'call-depth', name: 'synthetic', input: cyclic },
    undefined,
    undefined,
    { redactDepth: 0 },
  );
  if (event.type !== 'tool.call') throw new Error('unexpected event variant');
  assert.deepEqual(event.input, { name: '[truncated]', self: '[truncated]' });
});
