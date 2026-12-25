import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { truncateText } from '@dirijen/exec';
import {
  type AdapterInfo,
  type AgentAdapter,
  CONTRACT_VERSION,
  type Dirijen,
  type DirijenEvent,
  type Message,
  type SessionSearchHit,
} from '@dirijen/protocol';
import fc from 'fast-check';
import { parseArgs } from '../src/cli/args.ts';
import {
  type CliContext,
  COMMANDS,
  HELP,
  installSkills,
  relativeAge,
  renderTranscript,
} from '../src/cli/commands.ts';
import { loadWrappers, wrapperSpecifiers } from '../src/cli/wrappers.ts';
import { runConformance } from '../src/conformance/suite.ts';
import {
  assistantText,
  readPolicyRules,
  runConformance as reExportedConformance,
  runOnce,
} from '../src/index.ts';
import { fakeCliPorts } from './fake-cli-ports.ts';
import { fcParams } from './setup-fc.ts';

function fakeAdapter(
  overrides: Partial<AgentAdapter> & {
    onRun?: () => AsyncIterable<DirijenEvent>;
  } = {},
): AgentAdapter {
  return {
    contract: CONTRACT_VERSION,
    id: overrides.id ?? 'fake-cli',
    name: 'Fake CLI',
    tier: 'T2',
    capabilities: { streaming: true, resume: false, mcp: false, images: false },
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
      ...(overrides.attention ?? {}),
    },
    onNoAnswer: 'deny',
    probe: async () => ({ installed: true, binary: 'fake', version: '1.0.0', auth: { state: 'unknown' } }),
    async *run() {
      if (overrides.onRun) {
        yield* overrides.onRun();
        return;
      }
      yield { type: 'text.delta', text: 'hello from fake' };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    ...overrides,
  };
}

function makeDirijenStub(
  overrides: {
    adapters?: AdapterInfo[];
    adapterDetail?: Record<string, AdapterInfo>;
    models?: { id: string; name?: string; default?: boolean }[];
    sessionsList?: Record<string, unknown>[];
    sessionGet?: Record<string, unknown>;
    setModel?: Record<string, unknown>;
    searchHits?: SessionSearchHit[];
    attentionList?: Record<string, unknown>[];
    answerResult?: string;
    policyDecision?: { action: string; reason: string };
  } = {},
): Dirijen {
  const defaultInfo: AdapterInfo = {
    id: 'fake',
    name: 'Fake',
    tier: 'T2',
    capabilities: { streaming: false, resume: false, mcp: false, images: false },
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    models: { listable: false, selectable: false },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    onNoAnswer: 'deny',
    probe: { installed: true, binary: 'fake', version: '1.2.3', auth: { state: 'unknown' } },
    source: 'builtin',
    quota: { reportable: false },
    session: { longLived: false, importable: false, history: false },
    permissions: { modes: [] },
    effort: { levels: [] },
  };
  return {
    adapters: {
      list: async () => overrides.adapters ?? [],
      get: async (id: string) => overrides.adapterDetail?.[id] ?? { ...defaultInfo, id },
      models: async () => overrides.models ?? [],
    },
    sessions: {
      list: async () => overrides.sessionsList ?? [],
      get: async (id: string) =>
        overrides.sessionGet ?? {
          id,
          adapterId: 'fake',
          cwd: '/workspace',
          state: 'idle',
          pendingAttention: [],
          model: undefined,
          activeModel: undefined,
        },
      setModel: async (id: string, model: string | null) =>
        overrides.setModel ?? {
          id,
          adapterId: 'fake',
          cwd: '/workspace',
          state: 'idle',
          pendingAttention: [],
          model: model ?? undefined,
          activeModel: model ?? undefined,
        },
      search: async () => overrides.searchHits ?? [],
      recall: async (id: string) => ({
        sessionId: id,
        adapterId: 'fake',
        cwd: '/workspace',
        updatedAt: 0,
        markdown: 'digest body here',
        chars: 16,
        truncated: false,
      }),
      messages: async () => [],
    },
    attention: {
      list: async () => overrides.attentionList ?? [],
      answer: async () => overrides.answerResult ?? 'applied',
    },
    policy: {
      explain: async () => overrides.policyDecision ?? { action: 'allow', reason: 'matched rule' },
    },
  } as unknown as Dirijen;
}

function makeCtx(
  argv: string[],
  dirijen: Dirijen,
  extra: Partial<CliContext> = {},
): {
  ctx: CliContext;
  out: string[];
} {
  const out: string[] = [];
  const ctx: CliContext = {
    ...fakeCliPorts({
      out: (line) => out.push(line),
    }),
    args: parseArgs(argv),
    withRuntime: async (fn) => fn(dirijen),
    ...extra,
  };
  return { ctx, out };
}

test('index re-exports conformance and runOnce helpers', () => {
  assert.equal(reExportedConformance, runConformance);
});

test('property: assistantText joins only top-level assistant text blocks in order', () => {
  const blockArb = fc.oneof(
    fc.record({ type: fc.constant('text' as const), text: fc.string({ maxLength: 30 }) }),
    fc.record({
      type: fc.constant('error' as const),
      message: fc.string({ maxLength: 20 }),
    }),
  );
  const msgArb = fc.record({
    id: fc.string({ minLength: 1, maxLength: 10 }),
    sessionId: fc.constant('ses_1'),
    seq: fc.nat({ max: 100 }),
    at: fc.nat({ max: 1000 }),
    role: fc.constantFrom('user' as const, 'assistant' as const, 'system' as const),
    agentId: fc.option(fc.string({ minLength: 1, maxLength: 8 }), { nil: undefined }),
    blocks: fc.array(blockArb, { maxLength: 5 }),
  });

  fc.assert(
    fc.property(fc.array(msgArb, { maxLength: 8 }), (messages) => {
      const expected = messages
        .filter((m) => m.role === 'assistant' && !m.agentId)
        .flatMap((m) => m.blocks)
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      assert.equal(assistantText(messages as Message[]), expected);
    }),
    fcParams,
  );
});

test('property: truncateText never exceeds max length for positive bounds', () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 60 }), fc.integer({ min: -5, max: 70 }), (text, max) => {
      const result = truncateText(text, max);
      if (max <= 0) {
        assert.equal(result, '');
      } else if (text.length <= max) {
        assert.equal(result, text);
      } else {
        assert.equal(result.length, max);
        assert.equal(result.endsWith('…'), true);
      }
    }),
    fcParams,
  );
});

test('property: relativeAge formats second, minute, hour, day, and week buckets', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1_000_000, max: 10_000_000_000 }),
      fc.integer({ min: -5_000, max: 30 * 24 * 3600 * 1000 }),
      (now, delta) => {
        const age = relativeAge(now - delta, now);
        const seconds = Math.max(0, Math.floor(delta / 1000));
        if (seconds < 60) assert.equal(age, 'just now');
        else if (seconds < 3600) assert.match(age, /^\d+m ago$/);
        else if (seconds < 86400) assert.match(age, /^\d+h ago$/);
        else if (seconds < 7 * 86400) assert.match(age, /^\d+d ago$/);
        else assert.match(age, /^\d+w ago$/);
      },
    ),
    fcParams,
  );
});

test('property: wrapperSpecifiers preserves flags first and trimmed non-empty env entries', () => {
  fc.assert(
    fc.property(
      fc.array(fc.string({ maxLength: 20 }), { maxLength: 5 }),
      fc.option(fc.string({ maxLength: 50 }), { nil: undefined }),
      (flags, env) => {
        const expectedEnv = (env ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        assert.deepEqual(wrapperSpecifiers(flags, env), [...flags, ...expectedEnv]);
      },
    ),
    fcParams,
  );
});

test('readPolicyRules parses arrays, { policy }, and rejects empty/invalid payloads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-policy-rules-'));
  try {
    const arrFile = join(dir, 'arr.json');
    await writeFile(arrFile, JSON.stringify([{ action: 'allow' }]), 'utf8');
    assert.deepEqual(await readPolicyRules(arrFile), [{ action: 'allow' }]);

    const objFile = join(dir, 'obj.json');
    await writeFile(objFile, JSON.stringify({ policy: [{ action: 'deny' }] }), 'utf8');
    assert.deepEqual(await readPolicyRules(objFile), [{ action: 'deny' }]);

    const emptyFile = join(dir, 'empty.json');
    await writeFile(emptyFile, JSON.stringify([]), 'utf8');
    await assert.rejects(() => readPolicyRules(emptyFile), /expected a JSON array/);

    const badFile = join(dir, 'bad.json');
    await writeFile(badFile, JSON.stringify({ other: true }), 'utf8');
    await assert.rejects(() => readPolicyRules(badFile), /expected a JSON array/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('runOnce runs one turn with and without policyFile and cleans up', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-runonce-'));
  try {
    const policyFile = join(dir, 'policy.json');
    await writeFile(policyFile, JSON.stringify([{ action: 'allow_once', tool: '*' }]), 'utf8');

    const adapterA = fakeAdapter({ id: 'a1' });
    const res1 = await runOnce({
      adapters: [adapterA],
      stateDir: join(dir, 'state1'),
      adapterId: 'a1',
      cwd: dir,
      prompt: 'say hello',
      policyFile,
    });
    assert.equal(res1.text, 'hello from fake');
    assert.equal(res1.stopReason, 'end_turn');
    assert.ok(res1.sessionId);

    // Adapter yielding turn.completed without stopReason and without text deltas -> fallback paths
    const adapterB = fakeAdapter({
      id: 'a2',
      async *onRun() {
        yield { type: 'turn.completed' } as unknown as DirijenEvent;
      },
    });
    const res2 = await runOnce({
      adapters: [adapterB],
      stateDir: join(dir, 'state2'),
      adapterId: 'a2',
      cwd: dir,
      prompt: 'empty reply',
    });
    assert.equal(res2.stopReason, 'unknown');
    assert.equal(res2.text, '');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadWrappers handles package.json exports, fallbacks, escaping entries, factories, arrays, exec specs, and bare specifiers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-wrappers-all-'));
  try {
    const modCode = (id: string) =>
      `export default {
        contract: '1',
        id: '${id}',
        name: '${id}',
        tier: 'T2',
        capabilities: { streaming: false, resume: false, mcp: false, images: false },
        auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
        attention: { structured: false, kinds: [], outcomes: [], persistence: 'none', policyBinding: false, policyIntercept: false },
        probe: async () => ({ installed: true, binary: '${id}', version: '1', auth: { state: 'unknown' } }),
        async *run() { yield { type: 'turn.completed', stopReason: 'end_turn' }; },
      };\n`;

    // 1. package.json with string exports + default function factory
    const pkgStr = join(dir, 'pkg-str');
    await mkdir(pkgStr);
    await writeFile(join(pkgStr, 'package.json'), JSON.stringify({ exports: './ent.mjs' }), 'utf8');
    await writeFile(
      join(pkgStr, 'ent.mjs'),
      `export default function () { return { contract: '1', id: 'fn-id', name: 'Fn', tier: 'T2', capabilities: { streaming: false, resume: false, mcp: false, images: false }, auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false }, attention: { structured: false, kinds: [], outcomes: [], persistence: 'none', policyBinding: false, policyIntercept: false }, probe: async () => ({ installed: true, binary: 'fn', version: '1', auth: { state: 'unknown' } }), async *run() {} }; }\n`,
      'utf8',
    );

    // 2. package.json with "." string export + array default
    const pkgDot = join(dir, 'pkg-dot');
    await mkdir(pkgDot);
    await writeFile(join(pkgDot, 'package.json'), JSON.stringify({ exports: { '.': './arr.mjs' } }), 'utf8');
    await writeFile(
      join(pkgDot, 'arr.mjs'),
      `export default [
        { contract: '1', id: 'arr-1', name: 'A1', tier: 'T2', capabilities: { streaming: false, resume: false, mcp: false, images: false }, auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false }, attention: { structured: false, kinds: [], outcomes: [], persistence: 'none', policyBinding: false, policyIntercept: false }, probe: async () => ({ installed: true, binary: 'a1', version: '1', auth: { state: 'unknown' } }), async *run() {} },
        { id: 'exec-1', name: 'Exec1', tier: 'T2', launch: { command: 'echo' }, rules: [{ match: { stream: 'stdout', pattern: '.*' }, emit: [] }] }
      ];\n`,
      'utf8',
    );

    // 3. package.json with { '.': { import: './imp.mjs' } }
    const pkgImp = join(dir, 'pkg-imp');
    await mkdir(pkgImp);
    await writeFile(
      join(pkgImp, 'package.json'),
      JSON.stringify({ exports: { '.': { import: './imp.mjs' } } }),
      'utf8',
    );
    await writeFile(join(pkgImp, 'imp.mjs'), modCode('imp-id'), 'utf8');

    // 4. package.json with non-matching export condition falling back to main
    const pkgMain = join(dir, 'pkg-main');
    await mkdir(pkgMain);
    await writeFile(
      join(pkgMain, 'package.json'),
      JSON.stringify({ exports: { '.': { require: './m.mjs' } }, main: './m.mjs' }),
      'utf8',
    );
    await writeFile(join(pkgMain, 'm.mjs'), modCode('main-id'), 'utf8');

    // 5. Fallback to index.mjs when package.json is invalid JSON
    const pkgIdx = join(dir, 'pkg-idx');
    await mkdir(pkgIdx);
    await writeFile(join(pkgIdx, 'package.json'), 'not-json{', 'utf8');
    await writeFile(join(pkgIdx, 'index.mjs'), modCode('idx-id'), 'utf8');

    const loaded = await loadWrappers(['./pkg-str', pkgDot, pkgImp, pkgMain, pkgIdx], dir);
    assert.deepEqual(
      loaded.adapters.map((a) => a.id),
      ['fn-id', 'arr-1', 'exec-1', 'imp-id', 'main-id', 'idx-id'],
    );

    // 6. Entry escaping directory
    const pkgEscape = join(dir, 'pkg-escape');
    await mkdir(pkgEscape);
    await writeFile(
      join(pkgEscape, 'dirijen.adapter.json'),
      JSON.stringify({ entry: '../outside.mjs' }),
      'utf8',
    );
    await assert.rejects(() => loadWrappers([pkgEscape]), /escapes the adapter directory/);

    // 7. Empty directory -> no entry
    const pkgEmpty = join(dir, 'pkg-empty');
    await mkdir(pkgEmpty);
    await assert.rejects(() => loadWrappers([pkgEmpty]), /has no dirijen\.adapter\.json/);

    // 8. Bare package specifier -> hits non-path branch in toImportable and fails resolveExports
    await assert.rejects(() => loadWrappers(['@dirijen/protocol']), /export createAdapter\(\)/);

    // 9. Non-existent local file -> hits stat().catch(() => null) then import failure
    await assert.rejects(() => loadWrappers([join(dir, 'does-not-exist.mjs')]));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI commands cover adapters, run, models, model, recall/sessions, read, attention, answer, conformance, skills, and policy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-cmds-'));
  try {
    // adapters: empty & detailed
    {
      const { ctx, out } = makeCtx(['adapters'], makeDirijenStub());
      await COMMANDS['adapters']?.(ctx);
      assert.match(out[0] ?? '', /no adapters loaded/);
    }
    {
      const base: AdapterInfo = {
        id: 'a1',
        name: 'A1',
        tier: 'T2',
        capabilities: { streaming: false, resume: false, mcp: false, images: false },
        auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
        probe: null,
        source: 'builtin',
        quota: { reportable: false },
        session: { longLived: false, importable: false, history: false },
        permissions: { modes: [] },
        effort: { levels: [] },
        models: { listable: false, selectable: false },
        attention: {
          structured: false,
          kinds: [],
          outcomes: [],
          persistence: 'none',
          policyBinding: false,
          policyIntercept: false,
        },
      };
      const stub = makeDirijenStub({
        adapters: [
          { ...base, id: 'a1' },
          { ...base, id: 'a2', attention: { ...base.attention, structured: true } },
          { ...base, id: 'a3' },
        ],
        adapterDetail: {
          a1: {
            ...base,
            id: 'a1',
            probe: { installed: true, binary: 'a1', version: '2.0', auth: { state: 'unknown' } },
          },
          a2: {
            ...base,
            id: 'a2',
            attention: { ...base.attention, structured: true },
            probe: { installed: false, reason: 'not in PATH' },
          },
          a3: { ...base, id: 'a3', probe: null },
        },
      });
      const r1 = makeCtx(['adapters'], stub);
      await COMMANDS['adapters']?.(r1.ctx);
      assert.match(r1.out.join('\n'), /installed 2\.0/);
      assert.match(r1.out.join('\n'), /missing: not in PATH/);
      assert.match(r1.out.join('\n'), /ask=no\s+\?/);

      const rJson = makeCtx(['adapters', '--json'], stub);
      await COMMANDS['adapters']?.(rJson.ctx);
      assert.equal(rJson.out.length, 3);
    }

    // run: usage error, plain output, --json output
    {
      const stub = makeDirijenStub();
      await assert.rejects(
        () => COMMANDS['run']!(makeCtx(['run', 'only-id'], stub).ctx),
        /usage: dirijen run/,
      );
      const adapter = fakeAdapter({ id: 'run-a' });
      const runEnv = { DIRIJEN_STATE_DIR: join(dir, 'run-cmd-state') };
      const rText = makeCtx(['run', 'run-a', 'hi'], stub, {
        env: runEnv,
        loadWrappers: async () => ({ adapters: [adapter] }),
      });
      await COMMANDS['run']?.(rText.ctx);
      assert.equal(rText.out[0], 'hello from fake');

      const rJson = makeCtx(['run', 'run-a', 'hi', '--json', '--cwd', dir], stub, {
        env: runEnv,
        wrappers: { adapters: [adapter] },
      });
      await COMMANDS['run']?.(rJson.ctx);
      const parsed = JSON.parse(rJson.out[0] ?? '{}');
      assert.equal(parsed.text, 'hello from fake');
      assert.equal(parsed.stopReason, 'end_turn');
    }

    // models
    {
      const stubList = makeDirijenStub({
        models: [{ id: 'm1', name: 'Model One', default: true }, { id: 'm2' }],
      });
      const rList = makeCtx(['models', 'fake'], stubList);
      await COMMANDS['models']?.(rList.ctx);
      assert.deepEqual(rList.out, ['* m1  Model One', '  m2']);

      const rJson = makeCtx(['models', 'fake', '--json', '--refresh'], stubList);
      await COMMANDS['models']?.(rJson.ctx);
      assert.equal(JSON.parse(rJson.out[0] ?? '[]').length, 2);

      const rEmptyListable = makeCtx(
        ['models', 'fake'],
        makeDirijenStub({
          models: [],
          adapterDetail: {
            fake: {
              ...(await makeDirijenStub().adapters.get('fake')),
              models: { listable: true, selectable: true },
            },
          },
        }),
      );
      await COMMANDS['models']?.(rEmptyListable.ctx);
      assert.match(rEmptyListable.out[0] ?? '', /could not list models right now/);

      const rEmptySelectable = makeCtx(
        ['models', 'fake'],
        makeDirijenStub({
          models: [],
          adapterDetail: {
            fake: {
              ...(await makeDirijenStub().adapters.get('fake')),
              models: { listable: false, selectable: true },
            },
          },
        }),
      );
      await COMMANDS['models']?.(rEmptySelectable.ctx);
      assert.match(rEmptySelectable.out[0] ?? '', /any id its CLI accepts/);

      const rEmptyPlain = makeCtx(['models', 'fake'], makeDirijenStub({ models: [] }));
      await COMMANDS['models']?.(rEmptyPlain.ctx);
      assert.match(rEmptyPlain.out[0] ?? '', /does not declare how to list models$/);
    }

    // model
    {
      const stub = makeDirijenStub({
        sessionGet: { id: 's1', model: null, activeModel: undefined },
        setModel: { id: 's1', model: 'sonnet', activeModel: 'claude-sonnet' },
      });
      const rGet = makeCtx(['model', 's1'], stub);
      await COMMANDS['model']?.(rGet.ctx);
      assert.deepEqual(rGet.out, ['selected: (harness default)']);

      const rSet = makeCtx(['model', 's1', 'sonnet'], stub);
      await COMMANDS['model']?.(rSet.ctx);
      assert.deepEqual(rSet.out, ['selected: sonnet', 'last reported by the harness: claude-sonnet']);

      const rDefault = makeCtx(['model', 's1', 'default'], stub);
      await COMMANDS['model']?.(rDefault.ctx);
    }

    // recall & sessions invalid count, --json with snippets, empty list/search
    {
      const stub = makeDirijenStub({
        searchHits: [
          {
            sessionId: 's1',
            adapterId: 'fake',
            title: null,
            cwd: '/w',
            updatedAt: Date.now(),
            nativeId: null,
            score: 1,
            snippets: [
              { seq: 1, role: 'user', excerpt: 'one' },
              { seq: 2, role: 'assistant', excerpt: 'two' },
            ],
          },
        ],
        sessionsList: [{ id: 's1', state: 'waiting', adapterId: 'fake', cwd: '/w', pendingAttention: [{}] }],
      });
      assert.throws(
        () => COMMANDS['recall']!(makeCtx(['recall', 'q', '--limit', '-1'], stub).ctx),
        /non-negative integer/,
      );
      assert.throws(
        () => COMMANDS['recall']!(makeCtx(['recall', 'q', '--limit', '1.5'], stub).ctx),
        /non-negative integer/,
      );

      const rSnipJson = makeCtx(['recall', 'q', '--json', '--snippets', '1'], stub);
      await COMMANDS['recall']?.(rSnipJson.ctx);
      assert.equal(JSON.parse(rSnipJson.out[0] ?? '[]')[0].snippets.length, 1);

      const rEmptySearch = makeCtx(['recall', 'q'], makeDirijenStub({ searchHits: [] }));
      await COMMANDS['recall']?.(rEmptySearch.ctx);
      assert.deepEqual(rEmptySearch.out, ['no matching sessions']);

      const rSessionsList = makeCtx(['sessions'], stub);
      await COMMANDS['sessions']?.(rSessionsList.ctx);
      assert.match(rSessionsList.out[0] ?? '', /\(1 waiting\)/);

      const rSessionsJson = makeCtx(['sessions', '--json'], stub);
      await COMMANDS['sessions']?.(rSessionsJson.ctx);
      assert.equal(JSON.parse(rSessionsJson.out[0] ?? '[]').length, 1);

      const rSessionsEmpty = makeCtx(['sessions'], makeDirijenStub({ sessionsList: [] }));
      await COMMANDS['sessions']?.(rSessionsEmpty.ctx);
      assert.deepEqual(rSessionsEmpty.out, ['no sessions']);
    }

    // read formats & renderTranscript edge blocks
    {
      const stub = makeDirijenStub();
      assert.throws(
        () => COMMANDS['read']!(makeCtx(['read', 's1', '--format', 'xml'], stub).ctx),
        /--format must be one of/,
      );
      const rDigestJson = makeCtx(['read', 's1', '--query', 'foo', '--json'], stub);
      await COMMANDS['read']?.(rDigestJson.ctx);
      assert.equal(JSON.parse(rDigestJson.out[0] ?? '{}').markdown, 'digest body here');

      const rDigestPlain = makeCtx(['read', 's1', '--format', 'digest'], stub);
      await COMMANDS['read']?.(rDigestPlain.ctx);
      assert.equal(rDigestPlain.out[0], 'digest body here');

      const msgs: Message[] = [
        {
          id: 'm1',
          sessionId: 's1',
          seq: 1,
          at: 0,
          role: 'assistant',
          agentId: 'sub1',
          blocks: [
            { type: 'error', message: 'boom' },
            { type: 'diff', path: 'src/a.ts', diff: '+x' } as Message['blocks'][number],
            { type: 'image', url: 'https://example.com/a.png' } as unknown as Message['blocks'][number],
            {
              type: 'tool_call',
              id: 't1',
              name: 'shell',
              status: 'ok',
              input: 'ls -la',
              title: 'List',
            },
            {
              type: 'tool_call',
              id: 't2',
              name: 'edit',
              status: 'ok',
              input: { target: 42 },
              result: 'ok',
            },
            {
              type: 'tool_call',
              id: 't3',
              name: 'nop',
              status: 'ok',
              input: { unknownKey: true },
              title: 'NoInput',
            },
            { type: 'tool_call', id: 't4', name: 'bare', status: 'in_progress' },
          ],
        },
      ];
      const textOut = renderTranscript(msgs);
      assert.match(textOut.join('\n'), /error: boom/);
      assert.match(textOut.join('\n'), /\[diff\]/);

      const mdOut = renderTranscript(msgs, { markdown: true, compact: true });
      assert.match(mdOut.join('\n'), /- error: boom/);
      assert.match(mdOut.join('\n'), /- diff src\/a\.ts/);
      assert.match(mdOut.join('\n'), /- \[image\]/);
      assert.match(mdOut.join('\n'), /shell\(ls -la\) -> ok/);
      assert.match(mdOut.join('\n'), /edit\(42\) -> ok ok/);
      assert.match(mdOut.join('\n'), /nop\(NoInput\) -> ok/);
      assert.match(mdOut.join('\n'), /bare -> in_progress/);
    }

    // attention & answer
    {
      const rEmpty = makeCtx(['attention'], makeDirijenStub({ attentionList: [] }));
      await COMMANDS['attention']?.(rEmpty.ctx);
      assert.deepEqual(rEmpty.out, ['nothing is waiting for you']);

      const stub = makeDirijenStub({
        attentionList: [
          {
            id: 'req_1',
            kind: 'permission',
            sessionId: 's1',
            generation: 2,
            title: 'Allow bash?',
            detail: 'rm -rf /tmp/test',
            options: [{ id: 'allow', label: 'Allow once' }],
          },
        ],
      });
      const rList = makeCtx(['attention'], stub);
      await COMMANDS['attention']?.(rList.ctx);
      assert.match(rList.out.join('\n'), /Allow bash\?/);
      assert.match(rList.out.join('\n'), /Allow once/);

      assert.throws(
        () => COMMANDS['answer']!(makeCtx(['answer', 's1', 'req_1'], stub).ctx),
        /usage: dirijen answer/,
      );
      await assert.rejects(
        () => COMMANDS['answer']!(makeCtx(['answer', 's1', 'missing', 'allow'], stub).ctx),
        /no pending request 'missing'/,
      );
      const rAns = makeCtx(['answer', 's1', 'req_1', 'allow'], stub);
      await COMMANDS['answer']?.(rAns.ctx);
      assert.deepEqual(rAns.out, ['applied']);
    }

    // conformance command & suite branches
    {
      const base = await makeDirijenStub().adapters.get('fake');
      const stubFail = makeDirijenStub({
        adapterDetail: {
          bad1: {
            ...base,
            id: 'bad1',
            probe: { installed: true, binary: 'b', version: 'unknown', auth: { state: 'unknown' } },
            auth: { allowed: [], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
            attention: { ...base.attention, structured: true },
          },
          bad2: {
            ...base,
            id: 'bad2',
            probe: { installed: false, reason: 'missing' },
          },
          bad3: {
            ...base,
            id: 'bad3',
            probe: null,
          },
        },
      });
      const c1 = await runConformance(stubFail, 'bad1');
      assert.equal(c1[0]?.pass, false);
      assert.equal(c1[1]?.pass, false);
      assert.equal(c1[2]?.pass, true);
      const c2 = await runConformance(stubFail, 'bad2');
      assert.match(c2[0]?.detail ?? '', /missing/);
      const c3 = await runConformance(stubFail, 'bad3');
      assert.match(c3[0]?.detail ?? '', /not probed/);

      const exitCodes: number[] = [];
      const rFail = makeCtx(['conformance', 'bad1'], stubFail, {
        setExitCode: (code) => exitCodes.push(code),
      });
      await COMMANDS['conformance']?.(rFail.ctx);
      assert.deepEqual(exitCodes, [1]);
      assert.match(rFail.out.join('\n'), /FAIL C1/);

      const passExitCodes: number[] = [];
      const rPass = makeCtx(['conformance', 'ok'], makeDirijenStub(), {
        setExitCode: (code) => passExitCodes.push(code),
      });
      await COMMANDS['conformance']?.(rPass.ctx);
      assert.deepEqual(passExitCodes, []);
      assert.match(rPass.out.join('\n'), /ok\s+C1/);
    }

    // skills command & installSkills error + global install
    {
      const stub = makeDirijenStub();
      const rHelp = makeCtx(['skills'], stub);
      await COMMANDS['skills']?.(rHelp.ctx);
      assert.equal(rHelp.out[0], HELP);

      const globalHome = join(dir, 'home-skills');
      const globalInstalled = await installSkills({ global: true, homeDir: globalHome });
      assert.match(globalInstalled[0] ?? '', /home-skills\/\.agents\/skills\/dirijen-recall\/SKILL\.md$/);
      assert.match(globalInstalled[1] ?? '', /home-skills\/\.agents\/skills\/dirijen-agent\/SKILL\.md$/);

      const localCwd = join(dir, 'local-skills-cwd');
      await mkdir(localCwd);
      const localPorts = { cwd: localCwd, homeDir: join(dir, 'local-home') };
      const rInstallText = makeCtx(['skills', 'install'], stub, localPorts);
      await COMMANDS['skills']?.(rInstallText.ctx);
      assert.match(rInstallText.out[0] ?? '', /dirijen-recall\/SKILL\.md$/);
      assert.equal(rInstallText.out[0], join(localCwd, '.agents', 'skills', 'dirijen-recall', 'SKILL.md'));

      const rInstallJson = makeCtx(['skills', 'install', '--json'], stub, localPorts);
      await COMMANDS['skills']?.(rInstallJson.ctx);
      assert.equal(JSON.parse(rInstallJson.out[0] ?? '{}').installed.length, 2);

      await assert.rejects(
        () => installSkills({ sourceDir: join(dir, 'missing-skills'), targetDir: join(dir, 't') }),
        /built-in skill not found/,
      );
    }

    // policy command
    {
      const stub = makeDirijenStub();
      const rHelp = makeCtx(['policy'], stub);
      await COMMANDS['policy']?.(rHelp.ctx);
      assert.equal(rHelp.out[0], HELP);

      await assert.rejects(
        () => COMMANDS['policy']!(makeCtx(['policy', 'explain', '--kind', 'bogus'], stub).ctx),
        /unknown attention kind 'bogus'/,
      );

      const rExplain = makeCtx(
        ['policy', 'explain', '--kind', 'permission', '--agent', 'a1', '--tool', 'bash', '--command', 'ls'],
        stub,
      );
      await COMMANDS['policy']?.(rExplain.ctx);
      assert.equal(rExplain.out[0], 'allow  (matched rule)');
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
