/**
 * Recall policy/instructions and runtime limit options: deterministic clocks,
 * host-configurable prompts, and option overrides that preserve defaults.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { Session, SessionView } from '@dirijen/protocol';
import {
  resolveMediaLimits,
  resolveSearchLimits,
  resolveTranscriptLimits,
  resolveViewLimits,
} from '../src/config/limits.ts';
import { ingestToolEvent } from '../src/media.ts';
import { resolveRecallPolicy } from '../src/recall/config.ts';
import { buildContext, capabilityInstructions, prepareRecallContext } from '../src/recall/context.ts';
import { createGather } from '../src/recall/gather.ts';
import type { RecallInstructions } from '../src/recall/instructions.ts';
import { buildExplicitFallbackContext } from '../src/recall/pointers.ts';
import { createRecallSearch } from '../src/recall/rank.ts';
import { createRecallRuntime } from '../src/recall-runtime.ts';
import { defaultStateDir } from '../src/store.ts';

const sessionOf = (id: string, updatedAt = 0): Session => ({
  id,
  adapterId: 'a1',
  parentSessionId: null,
  cwd: '/work',
  title: id,
  state: 'idle',
  nativeId: null,
  forkFrom: null,
  commands: [],
  availableModes: [],
  availableEfforts: [],
  createdAt: 0,
  updatedAt,
  lastSeq: 0,
  pendingAttention: [],
  generation: 0,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
});

const viewOf = (session: Session, markdown: string): SessionView => ({
  sessionId: session.id,
  view: 'adaptive',
  source: 'dirijen-log',
  projectionHeadSeq: 1,
  markdown,
  lines: [markdown],
  pointers: [],
  totalLines: 1,
  tokens: 5,
  truncated: false,
  redactionCount: 0,
});

test('RecallPolicy defaults match the runtime defaults and merge overrides', () => {
  const defaults = resolveRecallPolicy();
  assert.equal(defaults.defaultMaxSessions, 2);
  assert.equal(defaults.defaultMaxTokens, 1_200);
  assert.equal(defaults.explicitScore, 100);
  assert.equal(defaults.compactionRecoveryScore, 50);
  const overridden = resolveRecallPolicy({ defaultMaxSessions: 4, instructions: { viewTool: 'lookup' } });
  assert.equal(overridden.defaultMaxSessions, 4);
  assert.equal(overridden.defaultMaxTokens, 1_200);
  assert.equal(overridden.instructions?.viewTool, 'lookup');
});

test('default recall instructions use the VCC workflow and remove installed skill-file paths', () => {
  const rendered = capabilityInstructions('cwd');
  assert.ok(rendered.includes('lossless full view'));
  assert.ok(rendered.includes('authoritative'));
  assert.ok(rendered.includes('lossy'));
  assert.ok(rendered.includes('verify referenced workspace files fresh'));
  assert.ok(rendered.includes('sessionId:Lstart-Lend'));
  assert.ok(rendered.includes('recall_view / recall_search MCP tools'));
  assert.ok(rendered.includes('contextLines: 4'));
  assert.ok(rendered.includes('cursor/nextCursor'));
  assert.ok(rendered.includes('CLI fallback only when MCP tools are unavailable'));
  assert.ok(rendered.includes('dirijen read SESSION_ID --view full --lines START-END --context-lines 4'));
  assert.ok(!rendered.includes('.agents/skills/dirijen-recall'));
  assert.ok(!rendered.includes('Do not read, search for, or ask permission'));
  const resolved = resolveRecallPolicy().instructions;
  assert.equal(resolved?.skillFile, undefined);
});

test('recall instructions are host-configurable without leaking default CLI/MCP/skill names', () => {
  const instructions: RecallInstructions = {
    viewTool: 'lookup_view',
    searchTool: 'lookup_search',
    readCommand: 'host read SESSION_ID --full',
    briefCommand: 'host brief SESSION_ID',
    searchCommand: 'host find "QUERY"',
    skillFile: 'host/skills/recall/SKILL.md',
    notes: {
      explicit: 'Explicit host note using lookup_view and host read SESSION_ID --full.',
      general: 'General host note using lookup_view.',
      fallback: 'Fallback host note using host brief SESSION_ID.',
    },
  };
  const rendered = capabilityInstructions('cwd', instructions);
  assert.ok(rendered.includes('lookup_view / lookup_search MCP tools'));
  assert.ok(rendered.includes('host read SESSION_ID --full'));
  assert.ok(rendered.includes('host brief SESSION_ID'));
  assert.ok(rendered.includes('host/skills/recall/SKILL.md'));
  assert.ok(!rendered.includes('dirijen read'));
  assert.ok(!rendered.includes('.agents/skills/dirijen-recall'));
  assert.ok(!rendered.includes('recall_view / recall_search'));

  const gathered = {
    query: 'needle',
    scope: 'cwd' as const,
    totalTokens: 5,
    redactionCount: 0,
    references: [
      {
        explicit: true,
        session: sessionOf('s1', 0),
        markdown: 'body',
        reference: {
          sessionId: 's1',
          adapterId: 'a1',
          updatedAt: 0,
          view: 'brief' as const,
          pointers: [],
          tokens: 5,
          digestHash: 'abcd1234',
          truncated: false,
          source: 'dirijen-log' as const,
        },
        candidate: {
          sessionId: 's1',
          adapterId: 'a1',
          cwd: '/work',
          updatedAt: 0,
          score: 1,
          reason: 'explicit reference',
          snippets: [],
        },
      },
    ],
  };
  const context = buildContext(gathered, undefined, instructions);
  assert.ok(context.includes('Explicit host note using lookup_view'));
  assert.ok(!context.includes('recall_view({sessionId'));
  assert.ok(context.includes('REFERENCED SESSION'));

  const fallback = buildExplicitFallbackContext(
    () => sessionOf('s1', 0),
    [{ sessionId: 's1' }],
    new Set(),
    instructions,
  );
  assert.ok(fallback?.includes('Fallback host note using host brief SESSION_ID.'));
  assert.ok(fallback?.includes('lookup_view({sessionId: "s1", view: "brief"})'));
  assert.ok(fallback?.includes('host brief s1'));
  assert.ok(!fallback?.includes('dirijen read'));

  const custom = capabilityInstructions('all', {
    instructions: ['Scope is {scope}; call {viewTool} or run {briefCommand}.'],
    viewTool: 'custom_view',
    briefCommand: 'custom brief',
  });
  assert.ok(custom.includes('Scope is all; call custom_view or run custom brief.'));
});

test('prepareRecallContext injects custom instructions once per session', () => {
  const sent = new Set<string>();
  const instructions: RecallInstructions = { viewTool: 'host_view' };
  const first = prepareRecallContext({
    sessionId: 's1',
    scope: 'cwd',
    body: 'body',
    sent,
    instructions,
  });
  assert.ok(first.context.includes('host_view'));
  const second = prepareRecallContext({
    sessionId: 's1',
    scope: 'cwd',
    body: 'other',
    sent,
    instructions,
  });
  assert.equal(second.instructionsInjected, false);
  assert.ok(!second.context.includes('<dirijen_recall_instructions'));
});

test('RecallPolicy deterministic now is honored by gather/rank/search and query.now wins', async () => {
  const s1 = sessionOf('s1');
  const old = sessionOf('old', 0);
  const recent = sessionOf('recent', 1_000_000);
  const sessions = new Map([
    [s1.id, s1],
    [old.id, old],
    [recent.id, recent],
  ]);
  const hit = (sessionId: string, updatedAt: number) => ({
    sessionId,
    adapterId: 'a1',
    title: sessionId,
    cwd: '/work',
    updatedAt,
    nativeId: null,
    score: 1,
    snippets: [{ seq: 1, role: 'assistant', excerpt: 'needle excerpt' }],
  });

  let capturedQueryNow: number | undefined;
  const search = createRecallSearch({
    deps: {
      listSessions: () => [...sessions.values()],
      getSession: (id: string) => sessions.get(id),
      searchStore: (query: { now?: number }) => {
        capturedQueryNow = query.now;
        return [hit('old', 0), hit('recent', 1_000_000)];
      },
      projectedMessages: () => [],
      headSeq: () => 1,
      loadNative: async () => undefined,
      now: () => 999_999,
      providers: [],
      rankers: [],
    } as never,
    compileFor: async () => ({
      sessionId: 'old',
      projectionHeadSeq: 1,
      source: 'dirijen-log',
      nodes: [],
      lines: [],
      irLineCount: 0,
      compactSummary: false,
      redactionCount: 0,
    }),
    policy: { now: () => 1_000_000, keywordMaxLimit: 1 },
  });

  await search({ q: 'needle', limit: 5 });
  assert.equal(capturedQueryNow, 1_000_000, 'policy clock reaches searchStore when query omits now');
  await search({ q: 'needle', limit: 5, now: 777 });
  assert.equal(capturedQueryNow, 777, 'explicit query.now overrides policy clock');

  const gathered = await createGather({
    deps: {
      listSessions: () => [...sessions.values()],
      getSession: (id: string) => sessions.get(id),
      searchStore: () => [hit('old', 0), hit('recent', 1_000_000)],
      projectedMessages: () => [],
      headSeq: () => 1,
      loadNative: async () => undefined,
      now: () => 999_999,
      providers: [],
      rankers: [],
    } as never,
    viewFor: async (session) => viewOf(session, `needle body ${session.id}`),
    compileFor: async (session) =>
      ({
        sessionId: session.id,
        projectionHeadSeq: 1,
        source: 'dirijen-log',
        nodes: [],
        lines: [],
        irLineCount: 0,
        compactSummary: false,
        redactionCount: 0,
      }) as never,
    detectCompaction: async () => false,
    search: async (query) => {
      capturedQueryNow = query.now;
      return [hit('old', 0), hit('recent', 1_000_000)];
    },
    policy: { now: () => 1_000_000, defaultMinScore: 0 },
  })({ session: s1, query: 'needle', config: {} });
  assert.equal(capturedQueryNow, 1_000_000, 'gather passes deterministic now into search query');
  assert.deepEqual(
    gathered.references.map((item) => item.session.id),
    ['recent', 'old'],
    'recency uses the policy clock, so the newer session ranks first',
  );

  let runtimeSearchNow: number | undefined;
  const runtime = createRecallRuntime(
    {
      listSessions: () => [...sessions.values()],
      getSession: (id: string) => sessions.get(id),
      searchStore: (query) => {
        runtimeSearchNow = query.now;
        return [];
      },
      projectedMessages: () => [],
      headSeq: () => 1,
      loadNative: async () => undefined,
      now: () => 999_999,
      recallPolicy: { now: () => 42 },
    },
    {},
  );
  await runtime.search({ q: 'needle', limit: 1 });
  assert.equal(runtimeSearchNow, 42);
});

test('runtime limit resolvers preserve defaults and validate overrides', () => {
  assert.deepEqual(resolveMediaLimits(), { redactDepth: 12, inlineBase64MinLength: 512 });
  assert.deepEqual(resolveSearchLimits(), { ftsFetchLimitCap: 500, ftsFetchLimitMultiplier: 10 });
  assert.deepEqual(resolveViewLimits(), {
    compiledCacheEntries: 32,
    truncateAssistant: 128,
    truncateUser: 256,
    maxPatternLength: 500,
  });
  assert.deepEqual(resolveTranscriptLimits(), {
    maxCachedProjectors: 64,
    iteratorCleanupMs: 250,
  });
  assert.deepEqual(resolveMediaLimits({ inlineBase64MinLength: 0 }), {
    redactDepth: 12,
    inlineBase64MinLength: 512,
  });
});

test('defaultStateDir follows platform precedence with HOME before ctx fallback', () => {
  const homeCtx = createCtx({ quiet: true, env: { HOME: '/env/home' } });
  assert.equal(
    defaultStateDir({ ...homeCtx, cwd: () => '/workspace', homeDir: () => '/os/home' }),
    '/env/home/.dirijen',
  );
  const stateCtx = createCtx({ quiet: true, env: { HOME: '/env/home', DIRIJEN_STATE_DIR: './state' } });
  assert.equal(
    defaultStateDir({ ...stateCtx, cwd: () => '/workspace', homeDir: () => '/os/home' }),
    '/workspace/state',
  );
  const fallbackCtx = createCtx({ quiet: true, env: {} });
  assert.equal(
    defaultStateDir({ ...fallbackCtx, cwd: () => '/workspace', homeDir: () => '/os/home' }),
    '/os/home/.dirijen',
  );
});

test('ingestToolEvent accepts media limit overrides', async () => {
  const event = await ingestToolEvent(
    { type: 'tool.progress', id: 't1', output: 'abcdefgh' },
    undefined,
    undefined,
    { inlineBase64MinLength: 8 },
  );
  assert.equal(event.type === 'tool.progress' ? event.output : undefined, '[base64 omitted]');
  const kept = await ingestToolEvent({ type: 'tool.progress', id: 't1', output: 'abcdefgh' }, undefined);
  assert.equal(kept.type === 'tool.progress' ? kept.output : undefined, 'abcdefgh');
});
