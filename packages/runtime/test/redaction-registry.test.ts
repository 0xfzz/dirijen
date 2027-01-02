/**
 * Injectable redaction registry tests: default-rule parity, custom host rules,
 * cache separation, recall-path threading, and runtime option wiring.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Message, Session } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createRecallRuntime } from '../src/recall-runtime.ts';
import {
  createRedactor,
  DEFAULT_REDACTION_RULES,
  REDACTED,
  type RedactionRule,
  redactSecrets,
} from '../src/redact.ts';
import { createDirijen } from '../src/runtime.ts';
import { buildSessionView, compileTranscript, createTranscriptCompiler } from '../src/views/compiler.ts';
import { buildTranscriptIr } from '../src/views/ir.ts';

const HOST_TOKEN_RULE: RedactionRule = {
  id: 'synthetic-host-token',
  // Intentionally without /g: the engine normalizes custom patterns to global.
  pattern: /hosttok_[A-Za-z0-9]{8,}/,
  replace: () => REDACTED,
};

const HOST_HEADER_RULE: RedactionRule = {
  id: 'synthetic-host-header',
  pattern: /(X-Host-Value:\s*)(\S+)/gi,
  replace: (match, groups) => {
    const [prefix, value] = groups;
    if (value === REDACTED) return match;
    return `${prefix ?? ''}${REDACTED}`;
  },
};

test('default redaction rules preserve exact redactSecrets behavior', () => {
  assert.deepEqual(
    DEFAULT_REDACTION_RULES.map((rule) => rule.id),
    [
      'pem-private-key',
      'bearer-token',
      'jwt',
      'aws-access-key',
      'token-prefix',
      'url-credentials',
      'query-param',
      'credential-assignment',
      'env-line',
      'email',
    ],
  );
  const defaultRedactor = createRedactor();
  const samples = [
    '-----BEGIN PRIVATE KEY-----\nbody\n-----END PRIVATE KEY-----',
    'Bearer syntheticToken123456',
    'eyJabcdefgh.abcdefgh.abcdefgh',
    'AKIAABCDEFGHIJKLMNOP',
    'sk-ant-abcdefghij and sk-abcdefghijklmnop1234',
    'ghp_abcdefghijklmnopqrstuvwxyz1234 github_pat_abcdefghijklmnopqrstuvwxyz',
    'xoxb-1234567890-abcdef and drj_agent_abcdefghijklmnop1234',
    'https://user:secret@example.com/path',
    'https://example.com/?access_token=secret123&next=ok',
    'password = hunter2; api_key: xyz',
    'API_TOKEN=abc123\nSAFE=ok',
    'person@example.com',
    'ordinary prose with no credentials at all',
  ];
  for (const sample of samples) {
    assert.deepEqual(defaultRedactor.redact(sample), redactSecrets(sample), sample);
  }
});

test('createRedactor appends custom rules without mutating defaults', () => {
  const redactor = createRedactor([HOST_TOKEN_RULE, HOST_HEADER_RULE]);
  assert.deepEqual(
    redactor.rules.map((rule) => rule.id),
    [...DEFAULT_REDACTION_RULES.map((rule) => rule.id), 'synthetic-host-token', 'synthetic-host-header'],
  );
  assert.equal(
    DEFAULT_REDACTION_RULES.some((rule) => rule.id === 'synthetic-host-token'),
    false,
  );

  const input =
    'use hosttok_ABCDEFGH123 and hosttok_ZYXWVUT987, password=classicsecret, X-Host-Value: hosttok_ABCDEFGH123';
  const result = redactor.redact(input);
  assert.equal(
    result.text,
    `use ${REDACTED} and ${REDACTED}, password=${REDACTED}, X-Host-Value: ${REDACTED}`,
  );
  assert.equal(result.count, 4);

  // Baseline rules alone do not know the host shape...
  assert.equal(redactSecrets('use hosttok_ABCDEFGH123').count, 0);
  // ...and an already-redacted custom header stays idempotent.
  const already = redactor.redact(`X-Host-Value: ${REDACTED}`);
  assert.equal(already.text, `X-Host-Value: ${REDACTED}`);
  assert.equal(already.count, 0);
});

test('view compiler and transcript IR accept injected redactors and separate cache entries', () => {
  const redactor = createRedactor([HOST_TOKEN_RULE]);
  const messages: Message[] = [
    {
      id: 'm1',
      sessionId: 'ses_redact',
      seq: 1,
      at: 1,
      role: 'user',
      blocks: [{ type: 'text', text: 'keep hosttok_ABCDEFGH123 private' }],
    },
  ];
  const input = {
    sessionId: 'ses_redact',
    messages,
    projectionHeadSeq: 1,
    source: 'dirijen-log' as const,
  };

  const defaultCompiled = compileTranscript(input);
  assert.ok(defaultCompiled.lines.join('\n').includes('hosttok_ABCDEFGH123'));
  assert.equal(defaultCompiled.redactionCount, 0);

  const customCompiled = compileTranscript({ ...input, redactor });
  assert.ok(!customCompiled.lines.join('\n').includes('hosttok_ABCDEFGH123'));
  assert.ok(customCompiled.lines.join('\n').includes(REDACTED));
  assert.equal(customCompiled.redactionCount, 1);

  const directIr = buildTranscriptIr({ ...input, redactor });
  assert.ok(!directIr.lines.join('\n').includes('hosttok_ABCDEFGH123'));
  assert.equal(directIr.redactionCount, 1);

  const view = buildSessionView(customCompiled, { view: 'full' });
  assert.ok(!view.markdown.includes('hosttok_ABCDEFGH123'));
  assert.equal(view.redactionCount, 1);

  const compiler = createTranscriptCompiler();
  const defaultEntry = compiler.compile(input);
  const customEntry = compiler.compile({ ...input, redactor });
  assert.notEqual(defaultEntry, customEntry, 'redactor identity participates in cache keys');
  assert.ok(defaultEntry.lines.join('\n').includes('hosttok_ABCDEFGH123'));
  assert.ok(!customEntry.lines.join('\n').includes('hosttok_ABCDEFGH123'));
  assert.equal(compiler.size, 2);
  assert.equal(compiler.compile({ ...input, redactor }), customEntry);

  const boundCompiler = createTranscriptCompiler({ redactor });
  const boundEntry = boundCompiler.compile(input);
  assert.ok(!boundEntry.lines.join('\n').includes('hosttok_ABCDEFGH123'));
  assert.equal(boundCompiler.compile(input), boundEntry);
});

function sessionOf(id: string): Session {
  return {
    id,
    adapterId: 'adapter-a',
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

test('recall runtime threads the injected redactor through views, previews, and prompt recall', async () => {
  const redactor = createRedactor([HOST_TOKEN_RULE]);
  const session = { ...sessionOf('ses_recall'), title: 'hosttok_TITLE12345' };
  const messages: Message[] = [
    {
      id: 'm1',
      sessionId: session.id,
      seq: 1,
      at: 1,
      role: 'assistant',
      blocks: [{ type: 'text', text: 'stored hosttok_ABCDEFGH123 value' }],
    },
  ];
  const recall = createRecallRuntime({
    listSessions: () => [session],
    getSession: (id) => (id === session.id ? session : undefined),
    searchStore: () => [
      {
        sessionId: session.id,
        adapterId: session.adapterId,
        title: 'hosttok_TITLE12345',
        cwd: session.cwd,
        updatedAt: 0,
        nativeId: null,
        score: 1,
        snippets: [{ seq: 1, role: 'assistant', excerpt: 'snippet hosttok_SNIPPET123' }],
      },
    ],
    projectedMessages: () => messages,
    headSeq: () => 1,
    loadNative: async () => undefined,
    now: () => 0,
    redactor,
  });

  const view = await recall.viewFor(session, { view: 'full' });
  assert.ok(!view.markdown.includes('hosttok_ABCDEFGH123'));
  assert.ok(view.markdown.includes(REDACTED));

  const hits = await recall.search({ q: 'stored hosttok' });
  assert.equal(hits.length, 1);
  assert.ok(!hits[0]?.snippets[0]?.excerpt.includes('hosttok_SNIPPET123'));

  const outcome = await recall.recallForPrompt({
    session,
    text: 'check the stored value',
    opts: { timeoutMs: 5_000 },
    explicitContext: [{ sessionId: session.id, view: 'full' }],
  });
  assert.ok(outcome.context?.includes(`Inspect: recall_view({sessionId: "${session.id}", view: "brief"}).`));
  assert.ok(outcome.context?.includes('title: [REDACTED]'));
  assert.ok(!outcome.context?.includes('hosttok_ABCDEFGH123'));
  assert.ok(!outcome.context?.includes('hosttok_TITLE12345'));
});

test('createDirijen redactor option threads through views, digests, and search snippets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-redact-runtime-'));
  const adapter = defineAdapter({
    id: 'redact-adapter',
    name: 'Synthetic Redact Harness',
    tier: 'T0',
    probe: async () => ({
      installed: true,
      binary: 'synthetic',
      version: '1',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    onNoAnswer: 'deny',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async *run() {
      yield { type: 'session.started', sessionId: 'native_redact' };
      yield { type: 'text.delta', text: 'reply hosttok_REPLY12345 done' };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
  const runtime = await createDirijen({
    adapters: [adapter],
    stateDir: join(root, 'state'),
    redactor: createRedactor([HOST_TOKEN_RULE]),
  });
  try {
    const session = await runtime.sessions.create({
      adapterId: 'redact-adapter',
      cwd: root,
      onNoAnswer: 'deny',
    });
    await runtime.sessions.prompt(session.id, 'prompt hosttok_PROMPT12345 text');

    const view = await runtime.sessions.view(session.id, { view: 'full' });
    assert.ok(!view.markdown.includes('hosttok_PROMPT12345'));
    assert.ok(!view.markdown.includes('hosttok_REPLY12345'));
    assert.ok(view.markdown.includes(REDACTED));

    const digest = await runtime.sessions.recall(session.id);
    assert.ok(!digest.markdown.includes('hosttok_PROMPT12345'));
    assert.ok(!digest.markdown.includes('hosttok_REPLY12345'));
    assert.ok((digest.redactionCount ?? 0) >= 1);

    const hits = await runtime.sessions.search({ q: 'hosttok_PROMPT12345' });
    assert.ok(hits.length >= 1);
    for (const hit of hits) {
      assert.ok(!hit.title?.includes('hosttok_'));
      for (const snippet of hit.snippets) {
        assert.ok(!snippet.excerpt.includes('hosttok_PROMPT12345'));
      }
    }
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
