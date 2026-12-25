/** Recall / read / skills CLI commands, over a fake runtime (no core store). */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Dirijen, Message } from '@dirijen/protocol';
import { parseArgs } from '../src/cli/args.ts';
import {
  type CliContext,
  COMMANDS,
  formatSearchHit,
  installSkills,
  relativeAge,
  renderTranscript,
  skillsSourceDir,
} from '../src/cli/commands.ts';
import { loadReadOnlyAdapters } from '../src/cli/wrappers.ts';
import { fakeCliPorts } from './fake-cli-ports.ts';

interface FakeHit {
  sessionId: string;
  adapterId: string;
  title: string | null;
  cwd: string;
  updatedAt: number;
  nativeId: string | null;
  score: number;
  snippets: { seq: number; role: string; excerpt: string }[];
}

type Call = { method: string; args: unknown[] };

const hit = (): FakeHit => ({
  sessionId: 'ses_1',
  adapterId: 'adapter-a',
  title: 'Fix auth',
  cwd: '/workspace/repo',
  updatedAt: Date.now() - 5 * 60_000,
  nativeId: null,
  score: 1.5,
  snippets: [
    { seq: 3, role: 'user', excerpt: 'FIRSTSNIP auth broke' },
    { seq: 9, role: 'assistant', excerpt: 'SECONDSNIP fixed' },
  ],
});

const message = (role: Message['role'], blocks: Message['blocks']): Message => ({
  id: `m_${role}`,
  sessionId: 'ses_1',
  seq: 1,
  at: 0,
  role,
  blocks,
});

function fakeRuntime(
  impl: {
    searchHits?: FakeHit[];
    digestMarkdown?: string;
    messages?: Message[];
    sourceCwd?: string;
    sessionsList?: unknown[];
    attentionList?: unknown[];
  } = {},
): { dirijen: Dirijen; calls: Call[] } {
  const calls: Call[] = [];
  const record = (method: string, args: unknown[]): void => {
    calls.push({ method, args });
  };
  const dirijen = {
    sessions: {
      search: async (query: unknown) => {
        record('search', [query]);
        return impl.searchHits ?? [];
      },
      recall: async (id: string, opts?: unknown) => {
        record('recall', [id, opts]);
        return {
          sessionId: id,
          adapterId: 'adapter-a',
          cwd: impl.sourceCwd ?? '/workspace/repo',
          updatedAt: Date.now(),
          markdown: impl.digestMarkdown ?? 'digest text',
          chars: (impl.digestMarkdown ?? 'digest text').length,
          truncated: false,
        };
      },
      messages: async (id: string, opts?: unknown) => {
        record('messages', [id, opts]);
        return impl.messages ?? [];
      },
      list: async () => {
        record('list', []);
        return impl.sessionsList ?? [];
      },
      get: async (id: string) => {
        record('get', [id]);
        return {
          id,
          adapterId: 'adapter-a',
          cwd: impl.sourceCwd ?? '/workspace/repo',
          state: 'idle',
          pendingAttention: [] as string[],
          title: 'Source',
        };
      },
      create: async (init: unknown) => {
        record('create', [init]);
        return { id: 'ses_new' };
      },
      prompt: async (id: string, prompt: unknown) => {
        record('prompt', [id, prompt]);
        return { id: 'turn_1', sessionId: id };
      },
    },
    attention: {
      list: async () => impl.attentionList ?? [],
    },
  };
  return { dirijen: dirijen as unknown as Dirijen, calls };
}

function fakeCtx(argv: readonly string[], dirijen: Dirijen, opts: { forbidLoaders?: boolean } = {}) {
  const lines: string[] = [];
  const runtime = { readOnly: false, writable: false, loaders: 0 };
  const ctx: CliContext = {
    ...fakeCliPorts({
      out: (line) => {
        lines.push(line);
      },
    }),
    args: parseArgs(argv),
    withRuntime: async (fn) => {
      runtime.writable = true;
      await fn(dirijen);
    },
    withReadOnlyRuntime: async (fn) => {
      runtime.readOnly = true;
      await fn(dirijen);
    },
    loadWrappers: async () => {
      runtime.loaders += 1;
      if (opts.forbidLoaders) throw new Error('wrappers must not load');
      return { adapters: [] };
    },
  };
  return { ctx, lines, runtime };
}

const callFor = (calls: readonly Call[], method: string): Call | undefined =>
  calls.find((call) => call.method === method);

test('parseArgs — recall, read and skills flags', () => {
  const readArgs = parseArgs([
    'read',
    'ses_1',
    '--compact',
    '--tail',
    '3',
    '--query',
    'auth',
    '--max-chars',
    '6000',
    '--format',
    'digest',
  ]);
  assert.equal(readArgs.has('compact'), true);
  assert.equal(readArgs.flag('tail'), '3');
  assert.equal(readArgs.flag('query'), 'auth');
  assert.equal(readArgs.flag('max-chars'), '6000');
  assert.equal(readArgs.flag('format'), 'digest');

  const installArgs = parseArgs(['skills', 'install', '--global']);
  assert.equal(installArgs.has('global'), true);
  assert.equal(installArgs.positional(0), 'install');
});

test('recall — searches read-only, joins words, honours flags, never loads wrappers', async () => {
  const { dirijen, calls } = fakeRuntime({ searchHits: [hit()] });
  const { ctx, lines, runtime } = fakeCtx(
    [
      'recall',
      'fix',
      'auth',
      '--cwd',
      '/workspace/repo',
      '--adapter',
      'adapter-a',
      '--limit',
      '5',
      '--snippets',
      '1',
      '--state-dir',
      '/tmp/some-state',
    ],
    dirijen,
    { forbidLoaders: true },
  );
  await COMMANDS['recall']?.(ctx);
  assert.equal(runtime.readOnly, true);
  assert.equal(runtime.writable, false);
  assert.equal(runtime.loaders, 0);
  assert.deepEqual(callFor(calls, 'search')?.args, [
    { q: 'fix auth', adapterId: 'adapter-a', cwd: '/workspace/repo', limit: 5 },
  ]);
  const out = lines.join('\n');
  assert.match(out, /ses_1/);
  assert.match(out, /adapter-a/);
  assert.match(out, /Fix auth/);
  assert.match(out, /FIRSTSNIP/);
  assert.doesNotMatch(out, /SECONDSNIP/, '--snippets 1 keeps only the first snippet');
});

test('recall — --json prints the hits as-is when --snippets is absent', async () => {
  const found = hit();
  const { dirijen } = fakeRuntime({ searchHits: [found] });
  const { ctx, lines } = fakeCtx(['recall', 'auth', '--json'], dirijen, { forbidLoaders: true });
  await COMMANDS['recall']?.(ctx);
  assert.deepEqual(JSON.parse(lines.join('\n')) as unknown, [found]);
});

test('recall — no query is a usage error before any runtime opens', () => {
  const { dirijen } = fakeRuntime();
  const { ctx, runtime } = fakeCtx(['recall'], dirijen);
  assert.throws(() => COMMANDS['recall']?.(ctx), /usage: dirijen recall <query>/);
  assert.equal(runtime.readOnly, false);
});

test('sessions search — alias for recall', async () => {
  const { dirijen, calls } = fakeRuntime({ searchHits: [hit()] });
  const { ctx, runtime } = fakeCtx(['sessions', 'search', 'hello', 'world'], dirijen, {
    forbidLoaders: true,
  });
  await COMMANDS['sessions']?.(ctx);
  assert.equal(runtime.readOnly, true);
  assert.deepEqual(callFor(calls, 'search')?.args, [{ q: 'hello world' }]);
});

test('sessions list and attention — read-only runtime', async () => {
  const listFake = fakeRuntime({
    sessionsList: [
      { id: 'ses_1', state: 'idle', adapterId: 'adapter-a', cwd: '/workspace/repo', pendingAttention: [] },
    ],
  });
  const listCtx = fakeCtx(['sessions'], listFake.dirijen, { forbidLoaders: true });
  await COMMANDS['sessions']?.(listCtx.ctx);
  assert.equal(listCtx.runtime.readOnly, true);
  assert.match(listCtx.lines.join('\n'), /ses_1/);

  const attentionFake = fakeRuntime({
    attentionList: [
      {
        id: 'req_1',
        kind: 'permission',
        sessionId: 'ses_1',
        title: 'Allow this?',
        options: [{ id: 'allow_once', label: 'Allow' }],
      },
    ],
  });
  const attentionCtx = fakeCtx(['attention'], attentionFake.dirijen, { forbidLoaders: true });
  await COMMANDS['attention']?.(attentionCtx.ctx);
  assert.equal(attentionCtx.runtime.readOnly, true);
  assert.match(attentionCtx.lines.join('\n'), /Allow this\?/);
});

test('read — no flags keeps the legacy output shape', async () => {
  const { dirijen, calls } = fakeRuntime({
    messages: [
      message('user', [{ type: 'text', text: 'hello' }]),
      message('assistant', [
        { type: 'tool_call', id: 't1', name: 'read', status: 'ok' },
        { type: 'error', message: 'boom' },
      ]),
    ],
  });
  const { ctx, lines, runtime } = fakeCtx(['read', 'ses_1'], dirijen, { forbidLoaders: true });
  await COMMANDS['read']?.(ctx);
  assert.equal(runtime.readOnly, true);
  assert.deepEqual(callFor(calls, 'messages')?.args, ['ses_1', undefined]);
  assert.deepEqual(lines, ['[user]', 'hello', '[assistant]', '  tool read: ok', '  error: boom']);
});

test('read — --compact collapses tool calls and --tail limits messages', async () => {
  const { dirijen, calls } = fakeRuntime({
    messages: [
      message('assistant', [
        {
          type: 'tool_call',
          id: 't1',
          name: 'read',
          status: 'ok',
          locations: [{ path: 'src/a.ts', line: 12 }],
          output: `${'x'.repeat(300)}ENDMARKER`,
        },
      ]),
    ],
  });
  const { ctx, lines } = fakeCtx(['read', 'ses_1', '--compact', '--tail', '2'], dirijen);
  await COMMANDS['read']?.(ctx);
  assert.deepEqual(callFor(calls, 'messages')?.args, ['ses_1', { limit: 2 }]);
  const out = lines.join('\n');
  assert.match(out, /read\(src\/a\.ts:12\) -> ok/);
  assert.doesNotMatch(out, /ENDMARKER/, 'tool output is truncated in compact mode');

  // The target falls back to a known input field when there is no location.
  const linesFor = renderTranscript(
    [
      message('assistant', [
        { type: 'tool_call', id: 't2', name: 'shell', status: 'ok', input: { command: 'git status' } },
      ]),
    ],
    { compact: true },
  );
  assert.ok(linesFor.some((line) => line.includes('shell(git status) -> ok')));
});

test('read — --query reads a recall digest capped by --max-chars', async () => {
  const { dirijen, calls } = fakeRuntime({ digestMarkdown: 'y'.repeat(500) });
  const { ctx, lines } = fakeCtx(['read', 'ses_1', '--query', 'auth', '--max-chars', '100'], dirijen, {
    forbidLoaders: true,
  });
  await COMMANDS['read']?.(ctx);
  assert.deepEqual(callFor(calls, 'recall')?.args, ['ses_1', { query: 'auth', maxChars: 100 }]);
  assert.equal(lines.join('\n').length, 100);
});

test('read — --format markdown and --max-chars on text output', async () => {
  const mdFake = fakeRuntime({
    messages: [
      message('user', [{ type: 'text', text: 'hi' }]),
      message('assistant', [{ type: 'text', text: 'done' }]),
    ],
  });
  const mdCtx = fakeCtx(['read', 'ses_1', '--format', 'markdown'], mdFake.dirijen);
  await COMMANDS['read']?.(mdCtx.ctx);
  const md = mdCtx.lines.join('\n');
  assert.match(md, /## user/);
  assert.match(md, /## assistant/);
  assert.match(md, /done/);

  const capFake = fakeRuntime({
    messages: [message('assistant', [{ type: 'text', text: 'z'.repeat(400) }])],
  });
  const capCtx = fakeCtx(['read', 'ses_1', '--max-chars', '50'], capFake.dirijen);
  await COMMANDS['read']?.(capCtx.ctx);
  assert.equal(capCtx.lines.join('\n').length, 50);
});

test('skills install — copies the canonical skills to a temp dir and overwrites stale copies', async () => {
  const target = await mkdtemp(join(tmpdir(), 'dirijen-cli-skills-'));
  try {
    assert.ok(skillsSourceDir().endsWith(join('src', 'skills')));
    assert.doesNotMatch(skillsSourceDir(), /[\\/]\.agents[\\/]skills$/);
    const installed = await installSkills({ targetDir: target });
    assert.deepEqual(installed, [
      join(target, 'dirijen-recall', 'SKILL.md'),
      join(target, 'dirijen-agent', 'SKILL.md'),
    ]);
    const recallSkill = await readFile(installed[0] as string, 'utf8');
    assert.match(recallSkill, /name: dirijen-recall/);
    const agentSkill = await readFile(installed[1] as string, 'utf8');
    assert.match(agentSkill, /name: dirijen-agent/);

    await writeFile(installed[0] as string, 'stale', 'utf8');
    await installSkills({ targetDir: target });
    assert.match(await readFile(installed[0] as string, 'utf8'), /name: dirijen-recall/);

    await assert.rejects(
      installSkills({ sourceDir: join(target, 'missing'), targetDir: target }),
      /built-in skill not found/,
    );
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

test('helpers — relativeAge and formatSearchHit', async () => {
  const now = 1_700_000_000_000;
  assert.equal(relativeAge(now - 30_000, now), 'just now');
  assert.equal(relativeAge(now - 5 * 60_000, now), '5m ago');
  assert.equal(relativeAge(now - 3 * 3_600_000, now), '3h ago');
  assert.equal(relativeAge(now - 2 * 86_400_000, now), '2d ago');
  assert.equal(relativeAge(now + 60_000, now), 'just now');

  const found = hit();
  assert.equal(formatSearchHit(found, { now: found.updatedAt + 5 * 60_000 }).length, 4);
  assert.equal(formatSearchHit(found, { snippets: 0 }).length, 2);
});

test('commands — recall and skills are registered', () => {
  assert.equal(typeof COMMANDS['recall'], 'function');
  assert.equal(typeof COMMANDS['skills'], 'function');
});

test('read — falls back to nativeHistory when projected messages are empty', async () => {
  const nativeMessages: Message[] = [
    message('user', [{ type: 'text', text: 'from native opencode' }]),
    message('assistant', [{ type: 'text', text: 'native answer' }]),
  ];
  const { dirijen } = fakeRuntime({ messages: [] });
  (dirijen.sessions as unknown as Record<string, unknown>)['nativeHistory'] = async () => ({
    messages: nativeMessages,
  });
  const { ctx, lines } = fakeCtx(['read', 'ses_native', '--format', 'json'], dirijen);
  await COMMANDS['read']?.(ctx);
  const parsed = JSON.parse(lines.join('\n')) as Message[];
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.blocks[0]?.type === 'text' ? parsed[0].blocks[0].text : '', 'from native opencode');
});

test('loadReadOnlyAdapters — discovers valid adapters and skips examples', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-ro-adapters-'));
  try {
    const adapterDir = join(root, 'packages', 'adapter-synthetic');
    const exampleDir = join(root, 'packages', 'adapter-flagged-example');
    await mkdir(adapterDir, { recursive: true });
    await mkdir(exampleDir, { recursive: true });
    await writeFile(
      join(adapterDir, 'package.json'),
      JSON.stringify({ name: '@example/harness-synthetic', main: './index.mjs' }),
      'utf8',
    );
    await writeFile(
      join(adapterDir, 'index.mjs'),
      `export default {
        id: 'synthetic-ro',
        name: 'Synthetic RO',
        tier: 'T0',
        capabilities: { streaming: false, resume: false },
        attention: { structured: false, kinds: [], outcomes: [], persistence: 'none', policyBinding: false, policyIntercept: false },
        onNoAnswer: 'deny',
        auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
        probe: async () => ({ installed: true, binary: 'synthetic', version: '1', auth: { state: 'unknown' } }),
        run: async function* () {},
      };\n`,
      'utf8',
    );
    await writeFile(
      join(exampleDir, 'package.json'),
      JSON.stringify({ name: '@example/harness-flagged-example', dirijenExample: true, main: './index.mjs' }),
      'utf8',
    );
    await writeFile(join(exampleDir, 'index.mjs'), 'throw new Error("should not load example");\n', 'utf8');

    const loaded = await loadReadOnlyAdapters({ cwd: root, home: root, cliEntryPath: join(root, 'cli.ts') });
    assert.ok(loaded.some((a) => a.id === 'synthetic-ro'));
    assert.equal(
      loaded.some((a) => a.id === 'flagged-example'),
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
