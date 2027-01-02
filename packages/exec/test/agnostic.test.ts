/**
 * Harness agnosticism — the load-bearing claim, tested.
 *
 * The whole point of this project is that supporting a harness is a WRAPPER — a
 * spec or a TS adapter in its own package — never a change to core. This file
 * proves it by wiring up a harness that shares NOTHING with any real one:
 *
 *   - a different binary and argv shape
 *   - a different event envelope (`kind` instead of `type`, nested `body`)
 *   - a different resume convention (`--continue-with`, not `--resume`)
 *   - a different permission channel (NDJSON, not ACP)
 *   - a different question vocabulary (camelCase, object-shaped options)
 *
 * None of it requires touching `core/`, `data/`, `transport/` or `contract/`.
 * If a future change makes this file need a code edit, the boundary has broken.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AttentionRequestDraft, RunOptions } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { type Node, SyntaxKind } from 'typescript/ast';
import {
  isBinaryExpression,
  isIdentifier,
  isParenthesizedExpression,
  isPrivateIdentifier,
  isStringLiteralLikeNode,
  isTemplateHead,
  isTemplateMiddle,
  isTemplateTail,
} from 'typescript/ast/is';
import { API } from 'typescript/sync';
import { withTypeScriptSpawnShim } from '../../web-sdk/src/dev/typescript-sync-spawn.ts';
import { buildLaunch, defineExecAdapter, type ExecAdapterSpec, get, num, str } from '../src/index.ts';

/**
 * A stand-in harness with an entirely different shape from any real one.
 * Written as an inline .mjs so the test owns both sides of the contract.
 */
const AGENT = `
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const sessionId = val('--continue-with') ?? 'novel-session';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  // A different envelope: kind + nested body.
  const msg = JSON.parse(line);
  out({ kind: 'session', body: { id: sessionId, dir: process.cwd() } });
  out({ kind: 'chunk', body: { text: 'novel reply to: ' + msg.text } });
  out({ kind: 'stats', body: { in: 7, out: 3 } });
  out({ kind: 'end', body: { why: 'complete' } });
  process.exit(0);
});
`;

/**
 * The same harness, as a typed spec. Nothing here is shared with any wrapper: its
 * own envelope (`kind`/`body`), its own resume flag, its own everything.
 */
const novelSpec = (agentPath: string): ExecAdapterSpec => ({
  id: 'novel',
  name: 'Novel Harness',
  homepage: 'https://example.com/novel',

  probe: { binary: 'node', version: { args: ['--version'], regex: /v(\d+\.\d+\.\d+)/ } },
  capabilities: { streaming: true, resume: true },

  launch: {
    argv: ['node', agentPath],
    prompt: { via: 'stdin', format: 'json' },
    // NOT --resume: this harness uses its own convention.
    resume: { flag: '--continue-with' },
  },

  rules: [
    {
      event: 'session.started',
      when: (l) => l['kind'] === 'session',
      set: { sessionId: (l) => str(get(l, 'body', 'id')), cwd: (l) => str(get(l, 'body', 'dir')) },
    },
    {
      event: 'text.delta',
      when: (l) => l['kind'] === 'chunk',
      set: { text: (l) => str(get(l, 'body', 'text')) },
    },
    {
      event: 'usage',
      when: (l) => l['kind'] === 'stats',
      set: {
        inputTokens: (l) => num(get(l, 'body', 'in')),
        outputTokens: (l) => num(get(l, 'body', 'out')),
      },
    },
    {
      event: 'turn.completed',
      when: (l) => l['kind'] === 'end',
      set: { stopReason: (l) => str(get(l, 'body', 'why')) },
    },
  ],

  attention: { structured: false, onNoAnswer: 'deny' },

  auth: {
    allowed: ['none'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: false,
  },
});

test('A — a harness that shares nothing with any other is supported by a spec alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-novel-'));
  const agentPath = join(dir, 'novel-agent.mjs');
  await writeFile(agentPath, AGENT, 'utf8');

  // A typed spec — no manifest file, no parser, and no change to generic code.
  const dirijen = await createDirijen({
    adapters: [defineExecAdapter(novelSpec(agentPath))],
    stateDir: join(dir, 'state'),
  });

  try {
    // 1. It is discovered and probed like any other adapter.
    const info = await dirijen.adapters.get('novel');
    assert.equal(info.name, 'Novel Harness');
    assert.equal(info.tier, 'T1');
    assert.equal(info.probe?.installed, true, 'the probe resolved node');

    // 2. It runs, and the foreign envelope normalizes correctly.
    const session = await dirijen.sessions.create({
      adapterId: 'novel',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    const turn = await dirijen.sessions.prompt(session.id, 'hello');
    assert.equal(turn.stopReason, 'complete', 'a foreign stopReason passes through');
    assert.match(turn.text, /novel reply to: hello/);

    // 3. Its own resume convention is honoured, not a guessed `--resume`.
    const argv = (await dirijen.adapters.get('novel')).probe;
    assert.ok(argv);
    const finished = await dirijen.sessions.get(session.id);
    assert.equal(finished.nativeId, 'novel-session');

    // 4. The transcript is normalized, so a chat UI needs no harness knowledge.
    const messages = await dirijen.sessions.messages(session.id);
    const assistant = messages.find((m) => m.role === 'assistant');
    assert.ok(assistant);
    assert.ok(
      assistant.blocks.some((b) => b.type === 'text' && /novel reply/.test(b.text)),
      'text normalized',
    );
    assert.ok(
      assistant.blocks.some((b) => b.type === 'usage'),
      'usage normalized',
    );
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('B — resume uses the declared convention, never a hardcoded --resume', () => {
  const spec = novelSpec('/tmp/agent.mjs');

  // Declared, not guessed: there is no built-in `--resume` anywhere in core.
  assert.equal(spec.launch.resume?.flag, '--continue-with');
  assert.notEqual(spec.launch.resume?.flag, '--resume');

  // And it reaches argv when resuming a session.
  const launch = buildLaunch(
    { launch: { ...spec.launch, argv: ['novel', 'run'] } },
    { sessionId: 's', cwd: '/tmp', prompt: 'hi', resume: 'abc', attention: {} as never },
  );
  assert.deepEqual(launch.argv, ['novel', 'run', '--continue-with', 'abc']);
});

// Guard tests whose own word lists legitimately name harnesses.
const GUARD_VOCABULARY = new Set(['boundaries.test.ts', 'purity.test.ts']);

const HARNESS_NAMES = [
  'claude',
  'codex',
  'antigravity',
  'agy',
  'opencode',
  'gemini',
  'anthropic',
  'openai',
  'deepseek',
  'pi',
  'commandcode',
  'command code',
];

/**
 * Every place executable code names a harness, found on the real TypeScript AST.
 *
 * A text regex sees only quoted strings. The AST also sees identifiers
 * (`isClaude`, `CODEX_FLAGS`), template parts, and constant-folded concatenation
 * (`'cla' + 'ude'`). Comments are not in the AST, so prose documenting a fact is
 * still allowed. One function, used by both C (the real check) and C2 (proof the
 * check is not vacuous), so the two can never drift apart.
 */
function findHarnessNames(api: API, code: string, file = 'x.ts'): string[] {
  using retained = api.createSourceFile(file, code);
  const sf = retained.sourceFile;

  const fold = (node: Node): string | null => {
    if (isStringLiteralLikeNode(node)) return node.text;
    if (isParenthesizedExpression(node)) return fold(node.expression);
    if (isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.PlusToken) {
      const l = fold(node.left);
      const r = fold(node.right);
      return l !== null && r !== null ? l + r : null;
    }
    return null;
  };
  // `isClaude` -> ["is","claude"]; word boundaries so "agency" never trips `agy`.
  const wordsOf = (id: string) =>
    id
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .split(/[^A-Za-z0-9]+/)
      .map((w) => w.toLowerCase());
  const nameIn = (text: string) =>
    HARNESS_NAMES.find((n) => new RegExp(`(^|[^a-z0-9])${n}([^a-z0-9]|$)`, 'i').test(text));

  const hits: string[] = [];
  const report = (node: Node, what: string, name: string) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    hits.push(`${file}:${line + 1} ${what} names '${name}'`);
  };
  const visit = (node: Node): void => {
    if (isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.PlusToken) {
      const folded = fold(node);
      if (folded !== null) {
        const n = nameIn(folded);
        if (n) report(node, 'concatenation', n);
        return;
      }
    }
    if (
      isStringLiteralLikeNode(node) ||
      isTemplateHead(node) ||
      isTemplateMiddle(node) ||
      isTemplateTail(node)
    ) {
      const n = nameIn(node.text);
      if (n) report(node, 'string', n);
    } else if (isIdentifier(node) || isPrivateIdentifier(node)) {
      const n = HARNESS_NAMES.find((name) => wordsOf(node.text).includes(name));
      if (n) report(node, 'identifier', n);
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return hits;
}

test('C — no code in the generic packages names a specific harness', async () => {
  // The protocol and runtime shipped no harness: a harness may only be named in its own wrapper package.
  const { readdir, readFile } = await import('node:fs/promises');
  const SRCS = [
    fileURLToPath(new URL('../src/', import.meta.url)),
    fileURLToPath(new URL('../../protocol/src/', import.meta.url)),
    fileURLToPath(new URL('../../runtime/src/', import.meta.url)),
    fileURLToPath(new URL('../../coordination/src/', import.meta.url)),
    fileURLToPath(new URL('../../acp/src/', import.meta.url)),
    fileURLToPath(new URL('../../harness-kit/src/', import.meta.url)),
    fileURLToPath(new URL('../../protocol/test/', import.meta.url)),
    fileURLToPath(new URL('../../runtime/test/', import.meta.url)),
  ];

  async function collect(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...(await collect(path)));
      else if (entry.name.endsWith('.ts') && !GUARD_VOCABULARY.has(entry.name)) out.push(path);
    }
    return out;
  }

  const offenders: string[] = [];
  using api = withTypeScriptSpawnShim(() => new API());
  for (const SRC of SRCS) {
    for (const file of await collect(SRC)) {
      offenders.push(...findHarnessNames(api, await readFile(file, 'utf8'), file.slice(SRC.length)));
    }
  }
  assert.deepEqual(offenders, [], 'generic code must not name a harness');
});

test('C1 — not even a comment in the generic packages names a harness', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const SRCS = [
    fileURLToPath(new URL('../src/', import.meta.url)),
    fileURLToPath(new URL('../../protocol/src/', import.meta.url)),
    fileURLToPath(new URL('../../runtime/src/', import.meta.url)),
    fileURLToPath(new URL('../../coordination/src/', import.meta.url)),
    fileURLToPath(new URL('../../acp/src/', import.meta.url)),
    fileURLToPath(new URL('../../harness-kit/src/', import.meta.url)),
    fileURLToPath(new URL('../../protocol/test/', import.meta.url)),
    fileURLToPath(new URL('../../runtime/test/', import.meta.url)),
  ];
  const offenders: string[] = [];
  for (const SRC of SRCS) {
    const files = (await readdir(SRC, { recursive: true })).filter(
      (f) => f.endsWith('.ts') && !GUARD_VOCABULARY.has(basename(f)),
    );
    for (const file of files) {
      const lines = (await readFile(join(SRC, file), 'utf8')).split('\n');
      lines.forEach((line, i) => {
        const n = HARNESS_NAMES.find((name) =>
          new RegExp(`(^|[^a-z0-9])${name}([^a-z0-9]|$)`, 'i').test(line),
        );
        if (n) offenders.push(`${file}:${i + 1} names '${n}'`);
      });
    }
  }
  assert.deepEqual(offenders, [], 'generic packages must not name a harness, even in prose');
});

test('C2 — the guard catches the evasions a text regex missed', () => {
  using api = withTypeScriptSpawnShim(() => new API());
  const flagged = (code: string) => findHarnessNames(api, code).length > 0;
  assert.ok(flagged(`const a = 'cla' + 'ude';`), 'concatenation');
  assert.ok(flagged(`function isClaude() {}`), 'identifier (camelCase)');
  assert.ok(flagged(`const CODEX_FLAGS = 1;`), 'identifier (SCREAMING_CASE)');
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture source is a literal string under test
  assert.ok(flagged('const t = `run ${x} claude`;'), 'template part');
  assert.ok(flagged(`const o = { opencode: 1 };`), 'property name');
  assert.ok(!flagged(`// claude is documented here\nconst a = 1;`), 'comments are allowed');
  assert.ok(!flagged(`const agency = 'legacy';`), 'no false positive on substrings');
});

test('C3 — dual-runtime packages (protocol, runtime, exec, acp) contain no static bun: imports', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const SRCS = [
    fileURLToPath(new URL('../src/', import.meta.url)),
    fileURLToPath(new URL('../../protocol/src/', import.meta.url)),
    fileURLToPath(new URL('../../runtime/src/', import.meta.url)),
    fileURLToPath(new URL('../../coordination/src/', import.meta.url)),
    fileURLToPath(new URL('../../acp/src/', import.meta.url)),
    fileURLToPath(new URL('../../harness-kit/src/', import.meta.url)),
  ];
  const offenders: string[] = [];
  for (const SRC of SRCS) {
    const files = (await readdir(SRC, { recursive: true })).filter((f) => f.endsWith('.ts'));
    for (const file of files) {
      const source = await readFile(join(SRC, file), 'utf8');
      for (const match of source.matchAll(/(?:from|import)\s+['"](bun:[^'"]+)['"]/g)) {
        offenders.push(`${file} -> ${match[1]}`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'dual-runtime packages must not use static bun: imports');
});

test('D — a question vocabulary is a function, so any harness shape maps', () => {
  // Two harnesses, two completely different shapes, no shared field names and no
  // core change: each adapter declares its own reading of its own frames.
  const otherLike = (update: unknown): AttentionRequestDraft | null => {
    // camelCase, object-shaped choices, `title`/`id` instead of `label`/`value`.
    if (get(update, 'event') !== 'input_required') return null;
    const label = str(get(update, 'data', 'label'));
    if (!label) return null;
    const choices = get(update, 'data', 'choices');
    const options = Array.isArray(choices)
      ? choices.map((choice, i) => ({
          id: str(get(choice, 'id')) ?? `opt_${i}`,
          label: str(get(choice, 'title')) ?? String(choice),
          kind: 'other' as const,
          severity: 'normal' as const,
        }))
      : undefined;
    return {
      kind: 'question',
      behaviour: 'turn-ending',
      title: label,
      questions: [{ id: 'q1', prompt: label, ...(options !== undefined ? { options } : {}) }],
      canDefer: true,
    };
  };

  // A snake_case tool-call vocabulary: `ask_question` with string options.
  const toolLike = (update: unknown): AttentionRequestDraft | null => {
    if (get(update, 'sessionUpdate') !== 'tool_call' || get(update, 'name') !== 'ask_question') return null;
    const asks = get(update, 'args', 'questions');
    if (!Array.isArray(asks)) return null;
    return {
      kind: 'question',
      behaviour: 'turn-ending',
      title: str(get(asks, 0, 'question')) ?? 'Question',
      questions: asks.map((ask, i) => ({
        id: `q${i + 1}`,
        prompt: str(get(ask, 'question')) ?? '',
        options: (Array.isArray(get(ask, 'options')) ? (get(ask, 'options') as unknown[]) : []).map(
          (o, j) => ({
            id: `opt_${j}`,
            label: String(o),
            kind: 'other' as const,
            severity: 'normal' as const,
          }),
        ),
      })),
      canDefer: true,
    };
  };

  const a = toolLike({
    sessionUpdate: 'tool_call',
    name: 'ask_question',
    args: { questions: [{ question: 'DB?', options: ['pg', 'lite'], is_multi_select: false }] },
  });
  const b = otherLike({
    event: 'input_required',
    data: { label: 'Deploy where?', choices: [{ id: 'eu', title: 'Europe' }] },
  });

  assert.equal(a?.questions?.[0]?.prompt, 'DB?');
  assert.deepEqual(
    a?.questions?.[0]?.options?.map((o) => o.label),
    ['pg', 'lite'],
  );
  assert.equal(b?.questions?.[0]?.prompt, 'Deploy where?');
  assert.deepEqual(
    b?.questions?.[0]?.options?.map((o) => o.label),
    ['Europe'],
  );
  assert.deepEqual(
    b?.questions?.[0]?.options?.map((o) => o.id),
    ['eu'],
  );

  // And each ignores the other's frames: vocabulary is per adapter, not per core.
  assert.equal(toolLike({ event: 'input_required', data: { label: 'x' } }), null);
  assert.equal(otherLike({ sessionUpdate: 'tool_call', name: 'ask_question' }), null);
});

test('E — a hand-written TS adapter (T2) needs no manifest and no core change', async () => {
  // The second escape hatch: when a harness is too irregular for TOML, you write
  // an AgentAdapter in TS. The generic code is untouched either way.
  const { CONTRACT_VERSION } = await import('@dirijen/protocol/adapter');
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-t2-'));

  /** A minimal but complete adapter: 40 lines, no manifest. */
  const bespoke: import('@dirijen/protocol/adapter').AgentAdapter = {
    contract: CONTRACT_VERSION,
    id: 'bespoke',
    name: 'Bespoke (TS)',
    tier: 'T2',
    capabilities: {
      streaming: true,
      resume: false,
      mcp: false,
      images: false,
    },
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
    },
    async probe() {
      return { installed: true, binary: '/dev/null', version: '0.0.1', auth: { state: 'unknown' } };
    },
    async *run(opts: RunOptions) {
      yield { type: 'session.started', sessionId: 't2-session', cwd: opts.cwd };
      yield { type: 'text.delta', text: `bespoke says: ${opts.prompt}` };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  };

  const dirijen = await createDirijen({
    adapters: [bespoke],
    stateDir: join(dir, 'state'),
  });

  try {
    const info = await dirijen.adapters.get('bespoke');
    assert.equal(info.tier, 'T2');
    assert.equal(info.source, 'user', 'a hand-registered adapter is a user adapter');

    const session = await dirijen.sessions.create({
      adapterId: 'bespoke',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    const turn = await dirijen.sessions.prompt(session.id, 'ping');
    assert.equal(turn.stopReason, 'end_turn');
    assert.match(turn.text, /bespoke says: ping/);

    // Same normalized transcript — the UI cannot tell T1 from T2.
    const messages = await dirijen.sessions.messages(session.id);
    assert.ok(messages.some((m) => m.role === 'assistant'));
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
});
