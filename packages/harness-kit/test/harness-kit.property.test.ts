/**
 * Property-based & exhaustive edge-case tests for `@dirijen/harness-kit` using `fast-check`.
 *
 * Covers:
 * - `common/capabilities.ts` (`capabilitiesFor`, `attentionFor`)
 * - `common/history-page.ts` (`pageNewestFirst`)
 * - `common/validate.ts` (`validateSpec`)
 * - `common/probe.ts` (`probeWith`, `modelsWith`, `loginWith`)
 * - `data/commands.ts` (`parseCommandMarkdownSummary`, `discoverCommandsFromSources`)
 * - `data/helpers.ts` (env/home/config, auth label sanitization, text/title, epochMillis, quota, failure/resume classifiers, questions)
 * - `data/mcp.ts` (`normalizeMcpStatus`, `sanitizeMcpTarget`, `mcpStatusesFromRecord`, `stripJsonc`, `readJsonConfig`)
 * - `transport/event-queue.ts` (state machine property tests across arbitrary operation traces)
 * - `transport/json-rpc-stdio.ts` (`startJsonRpcStdioTransport`, `createCoreCliRunner`, `readLfLines`)
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AdapterCtx, ByteStream, Child, Message, ProbeResult } from '@dirijen/protocol';
import { AdapterInvalidError, ATTENTION_KINDS } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import {
  attentionFor,
  capabilitiesFor,
  classifyFailureMessage,
  classifyResumeError,
  createCoreCliRunner,
  createEventQueue,
  discoverCommandsFromSources,
  epochMillis,
  extractTextBlocks,
  formatQuestionsDetail,
  loginWith,
  mcpStatusesFromRecord,
  mergeRuntimeEnv,
  modelsWith,
  normalizeMcpStatus,
  type ProbeAuthSpec,
  pageNewestFirst,
  parseCommandMarkdownSummary,
  probeWith,
  quotaStatus,
  quotaStatusForPercent,
  readJsonConfig,
  readLfLines,
  resolveConfigDir,
  resolveHomeDir,
  sanitizeAuthLabel,
  sanitizeMcpTarget,
  startJsonRpcStdioTransport,
  stripJsonc,
  truncateSessionTitle,
  validateSpec,
  xdgConfigHome,
  xdgDataHome,
} from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

function expectInstalled(result: ProbeResult): Extract<ProbeResult, { installed: true }> {
  assert.equal(result.installed, true);
  if (!result.installed) throw new Error('expected installed probe result');
  return result;
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-harness-kit-fc-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeFakeCtx(overrides: Partial<AdapterCtx> = {}): AdapterCtx {
  const noop = () => {};
  return {
    spawn: () => {
      throw new Error('unexpected spawn');
    },
    lines: readLfLines,
    fs: {
      read: async () => {
        throw new Error('ENOENT');
      },
      write: async () => {},
      append: async () => {},
      mkdir: async () => {},
      chmodIfExists: async () => {},
      size: async () => 0,
      readLines: async function* () {},
      remove: async () => {},
      createExclusive: async () => false,
      exists: async () => false,
      list: async () => [],
    } as unknown as AdapterCtx['fs'],
    process: {
      pid: 1,
      platform: process.platform,
      isAlive: () => false,
      claimLock: noop,
      releaseLock: noop,
      holdsLock: () => false,
    },
    homeDir: () => '/home/user',
    tmpDir: () => '/tmp',
    randomId: () => 'id-1',
    env: () => ({}),
    clock: { now: () => 1_700_000_000_000 },
    log: { debug: noop, info: noop, warn: noop, error: noop },
    which: async () => null,
    sleep: async () => {},
    cwd: () => '/workspace',
    ...overrides,
  };
}

function makeFakeChild(
  opts: {
    stdoutChunks?: Array<string | Uint8Array>;
    stderrChunks?: Array<string | Uint8Array>;
    stdoutThrow?: Error;
    stderrThrow?: Error;
    exitCode?: number;
    deferredExit?: boolean;
    holdStdout?: boolean;
    onWrite?: (data: string) => void;
    onStop?: () => void;
    onEnd?: () => void;
  } = {},
): { child: Child; finish: (code?: number) => void } {
  let resolveExit: (code: number) => void = () => {};
  const exited = opts.deferredExit
    ? new Promise<number>((resolve) => {
        resolveExit = resolve;
      })
    : Promise.resolve(opts.exitCode ?? 0);

  const makeStream = (
    chunks: Array<string | Uint8Array> | undefined,
    err?: Error,
    hold = false,
  ): ByteStream => ({
    async *[Symbol.asyncIterator]() {
      if (chunks) {
        for (const chunk of chunks) yield chunk;
      }
      if (err) throw err;
      if (hold) await new Promise<never>(() => {});
    },
  });

  const child: Child = {
    pid: 4242,
    stdout: makeStream(opts.stdoutChunks, opts.stdoutThrow, opts.holdStdout),
    stderr: makeStream(opts.stderrChunks, opts.stderrThrow),
    exited,
    write: (data) => {
      opts.onWrite?.(data);
      return true;
    },
    end: () => {
      opts.onEnd?.();
    },
    kill: () => {},
    stop: async () => {
      opts.onStop?.();
      resolveExit(opts.exitCode ?? 0);
      return opts.exitCode ?? 0;
    },
  };
  return {
    child,
    finish: (code = opts.exitCode ?? 0) => resolveExit(code),
  };
}

test('property: capabilitiesFor, attentionFor, and validateSpec enforce derivation invariants', async () => {
  const flag = fc.option(fc.constant('flag-value'), { nil: undefined });
  await fc.assert(
    fc.property(
      fc.record({
        mcpConfig: flag,
        attach: flag,
        fork: flag,
        permissionMode: flag,
        outputSchema: flag,
        effort: flag,
      }),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.option(
        fc.constant<{ flag?: string; modes: Record<string, string> }>({
          flag: '--mode',
          modes: { ask: 'default' },
        }),
        { nil: undefined },
      ),
      fc.option(
        fc.constant<{ flag?: string; modes: Record<string, string> }>({ modes: { ask: 'default' } }),
        { nil: undefined },
      ),
      fc.boolean(),
      (launch, hasCommands, hasListCommands, hasLogin, permsWithFlag, permsWithoutFlag, selectModel) => {
        const permissions = permsWithFlag ?? permsWithoutFlag;
        const caps = capabilitiesFor(
          {
            capabilities: {
              streaming: false,
              resume: false,
              // Conflicting overrides must be clamped by derived gating flags:
              mcp: true,
              images: true,
              fork: true,
              cancel: true,
              login: true,
            },
            launch,
            ...(hasCommands ? { commands: [] } : {}),
            ...(hasListCommands ? { listCommands: async () => [] } : {}),
            ...(hasLogin ? { login: { argv: ['tool', 'login'] } } : {}),
            ...(permissions ? { permissions } : {}),
          },
          { selectModel },
        );

        assert.equal(caps.streaming, false);
        assert.equal(caps.resume, false);
        assert.equal(caps.cancel, false);
        assert.equal(caps.mcp, launch.mcpConfig !== undefined);
        assert.equal(caps.images, launch.attach !== undefined);
        assert.equal(caps.selectModel, selectModel);
        assert.equal(caps.commands, hasCommands || hasListCommands);
        assert.equal(caps.fork, launch.fork !== undefined);
        assert.equal(caps.modes, launch.permissionMode !== undefined || permissions?.flag !== undefined);
        assert.equal(caps.structuredOutput, launch.outputSchema !== undefined);
        assert.equal(caps.effort, launch.effort !== undefined);
        assert.equal(caps.login, hasLogin);
      },
    ),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.boolean(),
      fc.subarray([...ATTENTION_KINDS]),
      fc.option(
        fc.constantFrom<'none' | 'session' | 'project' | 'global'>('none', 'session', 'project', 'global'),
        {
          nil: undefined,
        },
      ),
      fc.option(fc.boolean(), { nil: undefined }),
      fc.option(fc.boolean(), { nil: undefined }),
      (structured, kinds, persistence, policyBinding, policyIntercept) => {
        const att = attentionFor({
          structured,
          kinds,
          ...(persistence !== undefined ? { persistence } : {}),
          ...(policyBinding !== undefined ? { policyBinding } : {}),
          ...(policyIntercept !== undefined ? { policyIntercept } : {}),
          onNoAnswer: 'deny',
        });
        assert.equal(att.structured, structured);
        assert.deepEqual(att.kinds, kinds);
        assert.equal(att.persistence, persistence ?? 'none');
        assert.equal(att.policyBinding, policyBinding ?? false);
        assert.equal(att.policyIntercept, policyIntercept ?? structured);
        if (!structured) {
          assert.deepEqual(att.outcomes, []);
        } else {
          assert.equal(att.outcomes.includes('answers'), kinds.includes('question'));
          assert.equal(att.outcomes.includes('submitted'), kinds.includes('form'));
        }
      },
    ),
    fcParams,
  );

  // validateSpec property
  const validSlugArb = fc
    .tuple(fc.constantFrom(...'abc012'.split('')), fc.stringMatching(/^[a-z0-9-]{0,10}$/))
    .map(([a, b]) => `${a}${b}`);
  await fc.assert(
    fc.property(
      validSlugArb,
      fc.boolean(),
      fc.option(
        fc.constantFrom<'deny' | 'cancel' | 'defer' | 'allow_once'>('deny', 'cancel', 'defer', 'allow_once'),
        { nil: undefined },
      ),
      (id, structured, onNoAnswer) => {
        if (!structured && onNoAnswer === undefined) {
          assert.throws(() => validateSpec({ id, attention: { structured: false } }), AdapterInvalidError);
        } else {
          validateSpec({ id, attention: { structured, ...(onNoAnswer ? { onNoAnswer } : {}) } });
        }
      },
    ),
    fcParams,
  );
  assert.throws(() => validateSpec({ id: '-bad' }), AdapterInvalidError);
});

test('property: pageNewestFirst paginates chronologically without missing or duplicating items', async () => {
  const makeMessages = (count: number): Message[] =>
    Array.from({ length: count }, (_, i) => ({
      id: `m${i}`,
      sessionId: 's',
      seq: i,
      at: i,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: String(i) }],
    }));

  await fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 35 }),
      fc.option(fc.integer({ min: -5, max: 250 }), { nil: undefined }),
      (count, rawLimit) => {
        const all = makeMessages(count);
        const collected: Message[] = [];
        let cursor: string | undefined;
        let pages = 0;

        do {
          const page = pageNewestFirst(all, cursor, rawLimit);
          collected.unshift(...page.messages);
          cursor = page.nextCursor;
          pages += 1;
          assert.ok(pages <= count + 1);
        } while (cursor !== undefined);

        assert.deepEqual(collected, all);
      },
    ),
    fcParams,
  );

  const sample = makeMessages(3);
  for (const badCursor of ['-1', '4', '1.5', 'abc']) {
    assert.throws(() => pageNewestFirst(sample, badCursor, 2), /invalid history cursor/);
  }
});

test('property: helpers sanitize auth labels, parse epochs, classify errors, resolve dirs, and format text', async () => {
  await fc.assert(
    fc.property(
      fc.dictionary(fc.stringMatching(/^[A-Z_]{1,8}$/), fc.string({ maxLength: 10 }), { maxKeys: 5 }),
      fc.option(
        fc.dictionary(
          fc.stringMatching(/^[A-Z_]{1,8}$/),
          fc.option(fc.string({ maxLength: 10 }), { nil: undefined }),
          { maxKeys: 5 },
        ),
        { nil: undefined },
      ),
      (baseEnv, callerEnv) => {
        const fakeCtx = makeFakeCtx({ env: () => baseEnv });
        const merged = mergeRuntimeEnv(fakeCtx, callerEnv);
        for (const [k, v] of Object.entries(baseEnv)) {
          if (callerEnv?.[k] === undefined) assert.equal(merged[k], v);
        }
        for (const [k, v] of Object.entries(callerEnv ?? {})) {
          if (v !== undefined) assert.equal(merged[k], v);
        }
        // Undefined callerEnv preserves copy without mutating baseEnv.
        assert.notEqual(mergeRuntimeEnv(fakeCtx, undefined), baseEnv);
      },
    ),
    fcParams,
  );
  // Default process.env path when ctx is omitted.
  assert.equal(typeof mergeRuntimeEnv(undefined, { DIRIJEN_PROBE_KEY: '1' })['DIRIJEN_PROBE_KEY'], 'string');

  assert.equal(resolveConfigDir({ explicit: '  /custom/dir ', defaultSubpath: '.demo' }), '/custom/dir');
  assert.equal(
    resolveConfigDir({ envVar: 'DEMO_HOME', env: { DEMO_HOME: ' /env/dir ' }, defaultSubpath: '.demo' }),
    '/env/dir',
  );
  assert.equal(
    resolveConfigDir({ envVar: 'DEMO_HOME', env: {}, homeDir: '/h', defaultSubpath: '.demo' }),
    join('/h', '.demo'),
  );
  assert.equal(resolveHomeDir({ USERPROFILE: 'C:\\Users\\demo' }, '/fallback'), 'C:\\Users\\demo');
  assert.equal(resolveHomeDir({}, undefined), homedir());

  // sanitizeAuthLabel
  assert.equal(sanitizeAuthLabel(undefined), undefined);
  assert.equal(sanitizeAuthLabel('\u001b[31m   \u001b[0m'), undefined);
  assert.equal(sanitizeAuthLabel('Bearer secret-token'), undefined);
  assert.equal(sanitizeAuthLabel('a'.repeat(45)), undefined);
  const ansiEscapeRe = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[a-zA-Z]`);
  await fc.assert(
    fc.property(fc.string({ maxLength: 120 }), fc.integer({ min: 10, max: 80 }), (raw, maxLen) => {
      const out = sanitizeAuthLabel(raw, maxLen);
      if (out !== undefined) {
        assert.ok(out.length > 0 && out.length <= maxLen);
        assert.ok(!ansiEscapeRe.test(out));
      }
    }),
    fcParams,
  );
  assert.equal(sanitizeAuthLabel('user@example.com with extra description words', 15), 'user@example...');

  // extractTextBlocks & truncateSessionTitle
  assert.equal(extractTextBlocks(''), undefined);
  assert.equal(extractTextBlocks('hello'), 'hello');
  assert.equal(extractTextBlocks(123), undefined);
  assert.equal(extractTextBlocks([null, { type: 'text', text: '' }]), undefined);
  await fc.assert(
    fc.property(
      fc.array(fc.string({ minLength: 1, maxLength: 15 }), { minLength: 1, maxLength: 6 }),
      fc.constantFrom('\n', ' '),
      (texts, sep) => {
        const blocks = texts.flatMap((t, idx) =>
          idx % 2 === 0 ? [{ type: 'text', text: t }] : [null, { type: 'other' }, { type: 'text', text: t }],
        );
        assert.equal(extractTextBlocks(blocks, sep), texts.join(sep));
      },
    ),
    fcParams,
  );
  assert.equal(truncateSessionTitle(undefined), undefined);
  assert.equal(truncateSessionTitle('   \n  '), undefined);
  assert.equal(truncateSessionTitle('abcdef', 3), 'abc');
  await fc.assert(
    fc.property(fc.string({ maxLength: 100 }), fc.integer({ min: 4, max: 40 }), (text, maxLen) => {
      const res = truncateSessionTitle(text, maxLen);
      if (res !== undefined) assert.ok(res.length <= maxLen);
    }),
    fcParams,
  );

  // epochMillis, quotaStatus, quotaStatusForPercent
  assert.equal(epochMillis('not-a-date'), undefined);
  assert.equal(epochMillis(0), undefined);
  assert.equal(epochMillis(-50), undefined);
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 1e11 }), (secs) => {
      assert.equal(epochMillis(secs), secs * 1000);
    }),
    fcParams,
  );
  await fc.assert(
    fc.property(fc.integer({ min: 1e11 + 1, max: 1e13 }), (ms) => {
      assert.equal(epochMillis(ms), ms);
    }),
    fcParams,
  );
  await fc.assert(
    fc.property(fc.anything(), (v) => {
      const q = quotaStatus(v);
      assert.equal(q !== undefined, v === 'allowed' || v === 'warning' || v === 'rejected');
    }),
    fcParams,
  );
  await fc.assert(
    fc.property(fc.option(fc.integer({ min: 0, max: 150 }), { nil: undefined }), (pct) => {
      const s = quotaStatusForPercent(pct);
      if (pct === undefined || pct < 90) assert.equal(s, 'allowed');
      else if (pct >= 100) assert.equal(s, 'rejected');
      else assert.equal(s, 'warning');
    }),
    fcParams,
  );

  // classifyFailureMessage, formatQuestionsDetail, classifyResumeError
  assert.equal(classifyFailureMessage(undefined), 'provider_error');
  assert.equal(classifyFailureMessage('quota exhausted'), 'usage_limit');
  assert.equal(classifyFailureMessage('HTTP 401 unauthorized'), 'auth');
  assert.equal(classifyFailureMessage('ECONNRESET socket hangup'), 'transport_error');
  assert.equal(classifyFailureMessage('internal fault'), 'provider_error');
  assert.equal(formatQuestionsDetail([{ id: 'q1', prompt: 'Plain question' }]), 'Plain question');
  assert.equal(classifyResumeError(undefined), null);
  assert.equal(classifyResumeError('thread not found', 'native-1')?.message.includes("'native-1'"), true);
  assert.equal(
    classifyResumeError('thread not found')?.message.includes('Cannot resume conversation:'),
    true,
  );
});

test('property: stripJsonc preserves arbitrary JSON payloads wrapped with comments and trailing commas', async () => {
  const safeStrArb = fc.stringMatching(/^[a-zA-Z0-9 _.:/\\*-]{0,16}$/);
  const payloadArb = fc.record({
    a: fc.constantFrom('http://example.com//not-a-comment', '/* keep inside string */', 'trailing,'),
    b: safeStrArb,
    list: fc.array(safeStrArb, { maxLength: 4 }),
    num: fc.integer({ min: -100, max: 100 }),
  });

  await fc.assert(
    fc.property(payloadArb, (rawObj) => {
      const obj = { ...rawObj };
      const jsonc = `{
        // leading line comment
        "a": ${JSON.stringify(obj.a)}, /* inline comment */
        "b": ${JSON.stringify(obj.b)},
        "list": [${obj.list.map((x) => JSON.stringify(x)).join(', ')}, ],
        "num": ${obj.num},
      }`;
      assert.deepEqual(JSON.parse(stripJsonc(jsonc)), obj);
    }),
    fcParams,
  );

  // Also ensure escaped quotes inside strings work cleanly.
  assert.deepEqual(JSON.parse(stripJsonc('{"q": "say \\"hi\\" // ok"}')), { q: 'say "hi" // ok' });
});

test('mcp helpers handle status variants, sanitize targets, record conversion, and readJsonConfig options', async () => {
  assert.equal(normalizeMcpStatus(123), 'configured');
  assert.equal(normalizeMcpStatus('unknown-state'), 'configured');
  assert.equal(normalizeMcpStatus(' NEEDS AUTH '), 'needs_auth');

  assert.equal(sanitizeMcpTarget({}), undefined);
  assert.equal(sanitizeMcpTarget({ command: '   ' }), undefined);
  assert.equal(sanitizeMcpTarget({ url: '   ' }), undefined);
  assert.equal(sanitizeMcpTarget({ url: 'custom:opaque-target' }), 'custom:');
  assert.equal(
    sanitizeMcpTarget({ url: 'not a valid url://user:secret@host/path?a=1#h' }),
    'not a valid url://host/path',
  );
  assert.equal(
    sanitizeMcpTarget({
      command: [
        '/usr/bin/node',
        '--secret-token',
        'do-not-leak',
        '--env=X=1',
        'with space',
        '/opt/mcp/server.js',
      ],
    }),
    'node server.js',
  );
  assert.equal(sanitizeMcpTarget({ command: 'node', args: ['-y', 'ENV=1', '--quiet'] }), 'node');

  assert.deepEqual(mcpStatusesFromRecord('not-a-record', { source: 'config' }), []);
  const entries = mcpStatusesFromRecord(
    {
      bad: 'not-an-object',
      '': { command: 'x' },
      s1: { type: 'sse', url: 'https://mcp.example.com/sse', disabled: true },
      s2: { transport: 'streamable_http', serverUrl: 'https://api.example.com' },
      s3: { command: ['bun', 'run', 'srv'], enabled: false },
      s4: { misc: true },
    },
    { source: 'session', toolGroups: new Map([['s1', ['toolA']]]) },
  );
  assert.equal(entries.length, 4);
  assert.equal(entries[0]?.transport, 'sse');
  assert.equal(entries[0]?.status, 'disabled');
  assert.deepEqual(entries[0]?.tools, ['toolA']);
  assert.equal(entries[1]?.transport, 'http');
  assert.equal(entries[2]?.transport, 'stdio');
  assert.equal(entries[2]?.status, 'disabled');
  assert.equal(entries[3]?.transport, undefined);

  // readJsonConfig with fs, ctx.fs, non-record JSON, and missing file
  assert.deepEqual(await readJsonConfig('/missing.json', { fs: { read: async () => '[1,2,3]' } }), undefined);
  assert.deepEqual(
    await readJsonConfig('/cfg.json', {
      ctx: makeFakeCtx({
        fs: { ...makeFakeCtx().fs, read: async () => '{"ok": true}' },
      }),
    }),
    { ok: true },
  );
  assert.equal(await readJsonConfig('/does-not-exist-dirijen.json'), undefined);
});

test('parseCommandMarkdownSummary and discoverCommandsFromSources handle all frontmatter & filesystem cases', async () => {
  // Quotes, colons, multiline skip, body fallback, and >160 char truncation
  const quoted = parseCommandMarkdownSummary(
    '---\r\nname: \'demo\'\r\ndescription: "Desc"\r\nhint: <arg>\r\nignored: |\r\nno-colon\r\n: leading\r\nempty:\r\n---\r\nBody',
  );
  assert.deepEqual(quoted, { name: 'demo', description: 'Desc', hint: '<arg>' });

  const longBody = 'x'.repeat(170);
  const bodyFallback = parseCommandMarkdownSummary(`# Heading\n---\n\n${longBody}\nsecond`);
  assert.equal(bodyFallback.description, `${'x'.repeat(159)}…`);

  await withTempDir(async (dir) => {
    const skillsDir = join(dir, 'skills');
    const mdDir = join(dir, 'commands');
    await mkdir(join(skillsDir, 'valid-skill'), { recursive: true });
    await writeFile(
      join(skillsDir, 'valid-skill', 'SKILL.md'),
      '---\nargument-hint: <file>\n---\nFirst line',
    );
    // Subdir without SKILL.md -> skipped; file at root -> skipped; subdir with SKILL.md as directory -> safeReadText returns undefined
    await mkdir(join(skillsDir, 'no-skill'), { recursive: true });
    await mkdir(join(skillsDir, 'unreadable-skill', 'SKILL.md'), { recursive: true });
    await writeFile(join(skillsDir, 'stray.md'), 'ignored');
    // Symlink to valid-skill with blank name -> duplicate filtered out or blank stem skipped
    await mkdir(join(skillsDir, 'blank-name'), { recursive: true });
    await writeFile(join(skillsDir, 'blank-name', 'SKILL.md'), '---\nname: "   "\n---\nhi');
    await symlink(join(skillsDir, 'valid-skill'), join(skillsDir, 'linked-skill'));

    await mkdir(join(mdDir, 'ns'), { recursive: true });
    await writeFile(join(mdDir, 'top.md'), 'Top command');
    await writeFile(join(mdDir, 'ns', 'sub.md'), '---\nhint: <target>\n---\nNamespaced command');
    await writeFile(join(mdDir, '.md'), 'Empty stem skipped');
    await mkdir(join(mdDir, 'dir-named.md'), { recursive: true }); // unreadable as file
    await writeFile(join(mdDir, 'notes.txt'), 'Not markdown');

    const cmds = await discoverCommandsFromSources(
      [
        { dir: join(dir, 'missing-dir'), kind: 'skills' },
        { dir: skillsDir, kind: 'skills', prefix: 'skill:' },
        { dir: mdDir, kind: 'markdown', prefix: 'cmd:' },
      ],
      [
        { name: 'top', description: 'Built-in top' },
        { name: 'skill:valid-skill', description: 'Duplicate ignored' },
        { name: 'bad name', description: 'Filtered by validCommands' },
      ],
    );

    const names = cmds.map((c) => c.name);
    assert.ok(names.includes('skill:valid-skill'));
    assert.ok(names.includes('cmd:top'));
    assert.ok(names.includes('cmd:ns:sub'));
    assert.ok(names.includes('top'));
    assert.equal(names.includes('bad name'), false);
  });
});

test('property: createEventQueue obeys FIFO/state invariants across arbitrary operations', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.oneof(
          fc.record({ op: fc.constant('push' as const), value: fc.integer({ min: 0, max: 100 }) }),
          fc.record({ op: fc.constant('shift' as const) }),
          fc.record({ op: fc.constant('peek' as const) }),
          fc.record({ op: fc.constant('wake' as const) }),
          fc.record({ op: fc.constant('close' as const) }),
          fc.record({ op: fc.constant('fail' as const) }),
        ),
        { maxLength: 30 },
      ),
      async (ops) => {
        const q = createEventQueue<number>();
        const model: number[] = [];
        let closed = false;
        let failed = false;

        for (const step of ops) {
          switch (step.op) {
            case 'push':
              q.push(step.value);
              if (!closed && !failed) model.push(step.value);
              break;
            case 'shift':
              assert.equal(q.shift(), model.shift());
              break;
            case 'peek':
              assert.equal(q.peek(), model[0]);
              break;
            case 'wake':
              q.wake();
              break;
            case 'close':
              q.close();
              closed = true;
              break;
            case 'fail':
              q.fail(new Error('boom'));
              if (!closed) failed = true;
              break;
          }
          assert.equal(q.size, model.length);
          assert.equal(q.closed, closed);
        }

        if (failed) {
          for (const expected of model) assert.equal(await q.next(), expected);
          await assert.rejects(q.next(), /boom/);
        } else if (closed) {
          for (const expected of model) assert.equal(await q.next(), expected);
          assert.equal(await q.next(), undefined);
        }
      },
    ),
    fcParams,
  );

  // Also test asynchronous next() waiting on empty queue until push().
  const asyncQ = createEventQueue<number>();
  const pendingNext = asyncQ.next();
  queueMicrotask(() => asyncQ.push(99));
  assert.equal(await pendingNext, 99);
});

test('startJsonRpcStdioTransport and createCoreCliRunner handle requests, errors, EOF, aborts, and timeouts', async () => {
  assert.throws(
    () =>
      startJsonRpcStdioTransport({
        ctx: makeFakeCtx(),
        argv: [],
        label: 'rpc',
        onMessage: () => {},
      }),
    /argv is empty/,
  );

  // Full transport lifecycle: message dispatch, non-json debug log, pending resolve/reject, graceful close
  const sent: string[] = [];
  const debugLogs: unknown[] = [];
  let stopped = false;
  let ended = false;
  const { child, finish } = makeFakeChild({
    stdoutChunks: ['  \n', 'not-json\n', '[1,2,3]\n', '{"id":"1","result":"ok"}\n'],
    stderrThrow: new Error('stderr closed'),
    deferredExit: true,
    holdStdout: true,
    onWrite: (d) => sent.push(d),
    onEnd: () => {
      ended = true;
    },
    onStop: () => {
      stopped = true;
    },
  });
  const gotMessages: Array<Record<string, unknown>> = [];
  const transport = startJsonRpcStdioTransport({
    ctx: makeFakeCtx({
      spawn: () => child,
      sleep: async () => {},
      log: { debug: (e) => debugLogs.push(e), info: () => {}, warn: () => {}, error: () => {} },
    }),
    argv: ['tool', '--rpc'],
    label: 'demo',
    gracefulExitMs: 10,
    onMessage: (rec) => {
      gotMessages.push(rec);
      if (rec['id'] === '1') transport.resolvePending('1', rec['result']);
    },
  });

  const res = await transport.request<string>('1', 'req-1', { method: 'ping' });
  assert.equal(res, 'ok');
  assert.equal(transport.resolvePending('missing', 1), false);
  assert.equal(transport.rejectPending('missing', new Error('no')), false);

  const p2 = transport.request('2', 'req-2', { method: 'fail' });
  assert.equal(transport.rejectPending('2', new Error('explicit reject')), true);
  await assert.rejects(p2, /explicit reject/);

  const pPending = transport.request('3', 'req-3', { method: 'hang' });
  await transport.close();
  await transport.close(); // idempotent
  await assert.rejects(pPending, /demo closed/);
  await assert.rejects(transport.request('4', 'req-4', {}), /demo is closed/);
  assert.equal(ended, true);
  assert.equal(stopped, true);
  finish(0);

  // Custom lineReader throwing + pending request rejected on EOF + stderr line logged
  const errChild = makeFakeChild({
    stderrChunks: ['stderr-msg\n'],
  });
  const stderrLogs: unknown[] = [];
  const eofTransport = startJsonRpcStdioTransport({
    ctx: makeFakeCtx({
      spawn: () => errChild.child,
      sleep: async () => Promise.reject(new Error('sleep cancelled')),
      log: { debug: (e) => stderrLogs.push(e), info: () => {}, warn: () => {}, error: () => {} },
    }),
    argv: ['tool'],
    label: 'eof',
    gracefulExitMs: 5,
    lineReader: async function* () {
      yield* [];
      throw new Error('broken pipe');
    },
    onMessage: () => {},
  });
  await assert.rejects(eofTransport.request('x', 'eof-req', {}), /eof exited/);
  await eofTransport.close();
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(stderrLogs.length >= 1);

  // createCoreCliRunner: default ctx (no arg) + normal completion + timeout + pre-aborted
  const defaultRunner = createCoreCliRunner();
  const echo = await defaultRunner(process.execPath, [
    '-e',
    'process.stdout.write("out"); process.stderr.write("err");',
  ]);
  assert.equal(echo.exitCode, 0);
  assert.equal(echo.stdout, 'out');
  assert.equal(echo.stderr, 'err');

  await assert.rejects(
    defaultRunner(process.execPath, ['-e', ''], { signal: AbortSignal.abort(new Error('pre-aborted')) }),
    /pre-aborted/,
  );

  // Timeout via fake child that waits until abort stops it
  const hangChild = makeFakeChild({ stdoutChunks: [new Uint8Array([97, 98])], deferredExit: true });
  const timeoutRunner = createCoreCliRunner(
    makeFakeCtx({
      spawn: (_cmd, _args, spawnOpts) => {
        spawnOpts.signal?.addEventListener('abort', () => void hangChild.child.stop(), { once: true });
        return hangChild.child;
      },
    }),
  );
  await assert.rejects(timeoutRunner('slow', [], { timeoutMs: 15 }), /slow timed out after 15ms/);

  // Mid-flight caller abort + rejecting child.stop() caught cleanly
  const abortableChild = makeFakeChild({ deferredExit: true });
  abortableChild.child.stop = async () => {
    abortableChild.finish(1);
    throw new Error('stop error ignored');
  };
  const callerAc = new AbortController();
  const midFlightRunner = createCoreCliRunner(
    makeFakeCtx({
      spawn: (_cmd, _args, spawnOpts) => {
        spawnOpts.signal?.addEventListener('abort', () => void abortableChild.child.stop().catch(() => {}), {
          once: true,
        });
        return abortableChild.child;
      },
    }),
  );
  const runPromise = midFlightRunner('abortable', [], { signal: callerAc.signal, timeoutMs: 5_000 });
  setTimeout(() => callerAc.abort(new Error('mid-flight-abort')), 5);
  await assert.rejects(runPromise, /mid-flight-abort/);
});

test('probeWith, modelsWith, and loginWith cover all auth kinds, models modes, and login modes', async () => {
  // 1. Not installed
  const notFound = await probeWith(
    makeFakeCtx(),
    { binary: 'missing' },
    {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
  )();
  assert.deepEqual(notFound, { installed: false, reason: "'missing' is not on PATH" });

  // 2. Installed: no version, regex match with & without group, capture cap overflow, auth kinds
  const fakeAuth: AdapterCtx = makeFakeCtx({
    which: async () => '/usr/bin/tool',
    env: () => ({ API_KEY: '  secret  ', CFG_HOME: '/cfg' }),
    fs: {
      ...makeFakeCtx().fs,
      exists: async (p) =>
        p.endsWith('ok.json') || p.endsWith('empty.json') || p.endsWith('bad.json') || p.endsWith('plain'),
      read: async (p) => {
        if (p.endsWith('ok.json')) return '{"token":"x"}';
        if (p.endsWith('empty.json')) return '{}';
        if (p.endsWith('bad.json')) return '{not-json';
        return 'plain';
      },
    },
    spawn: (_cmd, args) => {
      if (args[0] === '--ver-group') return makeFakeChild({ stdoutChunks: ['tool v2.3.4\n'] }).child;
      if (args[0] === '--ver-whole') return makeFakeChild({ stdoutChunks: ['v9.9\n'] }).child;
      if (args[0] === '--ver-big')
        return makeFakeChild({ stdoutChunks: ['x'.repeat(9000), 'ignored'] }).child;
      if (args[0] === '--ver-throw') return makeFakeChild({ stdoutThrow: new Error('fail') }).child;
      if (args[0] === 'auth-ok')
        return makeFakeChild({ stdoutChunks: ['alice@example.com\n'], stderrChunks: ['warn\n'] }).child;
      if (args[0] === 'auth-bad') return makeFakeChild({ stdoutChunks: ['nope\n'], exitCode: 1 }).child;
      if (args[0] === 'auth-null') return makeFakeChild({ stdoutChunks: [''] }).child;
      if (args[0] === 'auth-err') return makeFakeChild({ stdoutThrow: new Error('read err') }).child;
      return makeFakeChild({ stdoutChunks: [''] }).child;
    },
  });

  const authPolicy = {
    allowed: ['oauth-personal' as const],
    orchestratorConsumerOAuth: 'allowed' as const,
    requiresUnmodifiedBinary: false,
  };

  assert.equal(
    expectInstalled(await probeWith(fakeAuth, { binary: 'tool' }, authPolicy)()).version,
    'unknown',
  );
  assert.equal(
    expectInstalled(
      await probeWith(
        fakeAuth,
        { binary: 'tool', version: { args: ['--ver-group'], regex: /v(\d+\.\d+\.\d+)/ } },
        authPolicy,
      )(),
    ).version,
    '2.3.4',
  );
  assert.equal(
    expectInstalled(
      await probeWith(
        fakeAuth,
        { binary: 'tool', version: { args: ['--ver-whole'], regex: /v\d+\.\d+/ } },
        authPolicy,
      )(),
    ).version,
    'v9.9',
  );
  assert.equal(
    expectInstalled(
      await probeWith(
        fakeAuth,
        { binary: 'tool', version: { args: ['--ver-big'], regex: /nope/ } },
        authPolicy,
      )(),
    ).version,
    'unknown',
  );
  assert.equal(
    expectInstalled(
      await probeWith(
        fakeAuth,
        { binary: 'tool', version: { args: ['--ver-throw'], regex: /nope/ } },
        authPolicy,
      )(),
    ).version,
    'unknown',
  );

  // Auth kinds: none, env, file (missing, plain, nonEmptyJson valid/empty/invalid), command (ok, fail, null, throw), anyOf
  assert.deepEqual(
    expectInstalled(await probeWith(fakeAuth, { binary: 'tool', auth: { kind: 'none' } }, authPolicy)()).auth,
    { state: 'unknown' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        { binary: 'tool', auth: { kind: 'env', names: ['MISSING_1', 'API_KEY'] } },
        authPolicy,
      )(),
    ).auth,
    { state: 'authenticated', mode: 'api-key', provider: 'env:API_KEY' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(fakeAuth, { binary: 'tool', auth: { kind: 'env', names: [] } }, authPolicy)(),
    ).auth,
    { state: 'unauthenticated', reason: 'no auth env var configured' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        { binary: 'tool', auth: { kind: 'file', path: '~/missing.json' } },
        authPolicy,
      )(),
    ).auth,
    { state: 'unauthenticated', reason: 'no credentials at ~/missing.json' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        {
          binary: 'tool',
          auth: { kind: 'file', path: '~/.tool/empty.json', configDirEnv: 'CFG_HOME', nonEmptyJson: true },
        },
        authPolicy,
      )(),
    ).auth,
    { state: 'unauthenticated', reason: 'empty credentials at ~/.tool/empty.json' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        { binary: 'tool', auth: { kind: 'file', path: '~/.tool/bad.json', nonEmptyJson: true } },
        authPolicy,
      )(),
    ).auth,
    { state: 'unauthenticated', reason: 'invalid credentials at ~/.tool/bad.json' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        { binary: 'tool', auth: { kind: 'file', path: '~/.tool/ok.json', nonEmptyJson: true } },
        authPolicy,
      )(),
    ).auth,
    { state: 'authenticated', mode: 'oauth-personal' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        { binary: 'tool', auth: { kind: 'file', path: '~/.tool/plain' } },
        authPolicy,
      )(),
    ).auth,
    { state: 'authenticated', mode: 'oauth-personal' },
  );

  // Command auth (ok with sanitized labels, unauthenticated, null -> unknown, thrown -> unknown)
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        {
          binary: 'tool',
          auth: {
            kind: 'command',
            args: ['auth-ok'],
            parse: (r) => ({
              state: 'authenticated',
              mode: 'oauth-personal',
              account: r.stdout,
              provider: 'corp',
            }),
          },
        },
        authPolicy,
      )(),
    ).auth,
    { state: 'authenticated', mode: 'oauth-personal', account: 'alice@example.com', provider: 'corp' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        {
          binary: 'tool',
          auth: {
            kind: 'command',
            args: ['auth-bad'],
            parse: () => ({ state: 'unauthenticated', reason: 'expired' }),
          },
        },
        authPolicy,
      )(),
    ).auth,
    { state: 'unauthenticated', reason: 'expired' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        { binary: 'tool', auth: { kind: 'command', args: ['auth-null'], parse: () => null } },
        authPolicy,
      )(),
    ).auth,
    { state: 'unknown' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        {
          binary: 'tool',
          auth: {
            kind: 'command',
            args: ['auth-err'],
            parse: () => {
              throw new Error('boom');
            },
          },
        },
        authPolicy,
      )(),
    ).auth,
    { state: 'unknown' },
  );

  // `anyOf` composite auth checks
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        {
          binary: 'tool',
          auth: {
            kind: 'anyOf',
            checks: [
              { kind: 'env', name: 'MISSING' },
              { kind: 'env', name: 'API_KEY' },
            ],
          },
        },
        authPolicy,
      )(),
    ).auth,
    { state: 'authenticated', mode: 'api-key', provider: 'env:API_KEY' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        {
          binary: 'tool',
          auth: {
            kind: 'anyOf',
            checks: [{ kind: 'none' }, { kind: 'env', name: 'MISSING' }],
          },
        },
        authPolicy,
      )(),
    ).auth,
    { state: 'unauthenticated', reason: 'MISSING is not set' },
  );
  assert.deepEqual(
    expectInstalled(
      await probeWith(
        fakeAuth,
        {
          binary: 'tool',
          auth: { kind: 'anyOf', checks: [{ kind: 'none' }] },
        },
        authPolicy,
      )(),
    ).auth,
    { state: 'unknown' },
  );

  // modelsWith
  assert.equal(modelsWith(fakeAuth, { binary: 'tool' }, undefined), undefined);
  assert.equal(modelsWith(fakeAuth, { binary: 'tool' }, { known: [] }), undefined);
  const stated = modelsWith(fakeAuth, { binary: 'tool' }, { known: [{ id: 'm1' }, { id: 'm1' }] });
  assert.deepEqual(await stated?.(), [{ id: 'm1' }]);
  const listed = modelsWith(
    makeFakeCtx({
      spawn: () => makeFakeChild({ stdoutChunks: ['m1\nm2\nm1\n'] }).child,
    }),
    { binary: 'tool' },
    {
      list: {
        args: ['models'],
        parse: (s) =>
          s
            .trim()
            .split('\n')
            .map((id) => ({ id })),
      },
    },
  );
  assert.deepEqual(await listed?.(), [{ id: 'm1' }, { id: 'm2' }]);

  // loginWith: undefined, empty argv, pipe mode (with output & without output + failure), TTY mode
  assert.equal(loginWith(fakeAuth, undefined), undefined);
  assert.deepEqual(await loginWith(fakeAuth, { argv: [] })?.(), {
    ok: false,
    detail: 'login.argv is empty',
  });

  const origInTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const origOutTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  try {
    // Force headless (non-TTY) branch deterministically regardless of runner PTY.
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });

    const pipeOk = loginWith(
      makeFakeCtx({
        spawn: () =>
          makeFakeChild({
            stdoutChunks: ['Visit https://example.com/auth\n'],
            stderrThrow: new Error('closed'),
          }).child,
      }),
      { argv: ['tool', 'login'] },
    );
    assert.deepEqual(await pipeOk?.(), { ok: true, detail: 'Visit https://example.com/auth' });

    const pipeEmptyOk = loginWith(
      makeFakeCtx({ spawn: () => makeFakeChild({ stdoutChunks: [], exitCode: 0 }).child }),
      { argv: ['tool', 'login'] },
    );
    assert.deepEqual(await pipeEmptyOk?.(), { ok: true, detail: 'login completed' });

    const pipeFail = loginWith(
      makeFakeCtx({ spawn: () => makeFakeChild({ stdoutChunks: [], exitCode: 2 }).child }),
      { argv: ['tool', 'login'] },
    );
    const abortCtrl = new AbortController();
    assert.deepEqual(await pipeFail?.({ signal: abortCtrl.signal }), {
      ok: false,
      detail: 'login exited with 2',
    });

    // Force TTY interactive branch.
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    const ttyOk = loginWith(makeFakeCtx({ spawn: () => makeFakeChild({ exitCode: 0 }).child }), {
      argv: ['tool', 'login'],
    });
    assert.deepEqual(await ttyOk?.(), { ok: true, detail: 'login completed' });
    const ttyFail = loginWith(makeFakeCtx({ spawn: () => makeFakeChild({ exitCode: 3 }).child }), {
      argv: ['tool', 'login'],
    });
    assert.deepEqual(await ttyFail?.(), { ok: false, detail: 'login exited with 3' });

    // Switch back to headless to test mid-flight abort and bounded login timeout
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });

    const abortAc = new AbortController();
    const slowAbortLogin = loginWith(
      makeFakeCtx({
        spawn: (_cmd, _args, spawnOpts) => {
          const fake = makeFakeChild({ deferredExit: true });
          spawnOpts.signal?.addEventListener('abort', () => fake.finish(-1), { once: true });
          return fake.child;
        },
      }),
      { argv: ['tool', 'login'] },
    );
    setTimeout(() => abortAc.abort(), 5);
    assert.deepEqual(await slowAbortLogin?.({ signal: abortAc.signal }), {
      ok: false,
      detail: 'login exited with -1',
    });

    const timedOutLogin = loginWith(
      makeFakeCtx({
        spawn: (_cmd, _args, spawnOpts) => {
          const fake = makeFakeChild({ deferredExit: true });
          spawnOpts.signal?.addEventListener('abort', () => fake.finish(-1), { once: true });
          return fake.child;
        },
      }),
      { argv: ['tool', 'login'], timeoutMs: 10 },
    );
    assert.deepEqual(await timedOutLogin?.(), { ok: false, detail: 'login exited with -1' });

    // Timeout callbacks inside readStdout (modelsWith) and runCommandCapture (command auth)
    const timedOutModels = modelsWith(
      makeFakeCtx({
        spawn: (_cmd, _args, spawnOpts) => {
          let stopWait = () => {};
          const blockingStdout: ByteStream = {
            async *[Symbol.asyncIterator]() {
              await new Promise<void>((resolve) => {
                stopWait = resolve;
                spawnOpts.signal?.addEventListener('abort', () => resolve(), { once: true });
              });
            },
          };
          return {
            ...makeFakeChild({ deferredExit: true }).child,
            stdout: blockingStdout,
            stop: async () => {
              stopWait();
              return 0;
            },
          };
        },
      }),
      { binary: 'tool' },
      { list: { args: ['models'], timeoutMs: 5, parse: () => [] } },
    );
    assert.deepEqual(await timedOutModels?.(), []);

    const timedOutCmdAuth = await probeWith(
      makeFakeCtx({
        which: async () => '/usr/bin/tool',
        spawn: (_cmd, _args, spawnOpts) => {
          const fake = makeFakeChild({ deferredExit: true });
          spawnOpts.signal?.addEventListener('abort', () => fake.finish(-1), { once: true });
          return fake.child;
        },
      }),
      { binary: 'tool', auth: { kind: 'command', args: ['status'], timeoutMs: 5, parse: () => null } },
      authPolicy,
    )();
    assert.deepEqual(expectInstalled(timedOutCmdAuth).auth, { state: 'unknown' });
  } finally {
    if (origInTty) Object.defineProperty(process.stdin, 'isTTY', origInTty);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
    if (origOutTty) Object.defineProperty(process.stdout, 'isTTY', origOutTty);
    else delete (process.stdout as { isTTY?: boolean }).isTTY;
  }
});

// Pinned regression: lowercasing cannot hide prototype keys — "constructor"
// and "__proto__" reach the map verbatim and must take the fallback.
test('regression: normalizeMcpStatus falls back for Object.prototype keys', () => {
  assert.equal(normalizeMcpStatus('constructor'), 'configured');
  assert.equal(normalizeMcpStatus('__proto__'), 'configured');
  assert.equal(normalizeMcpStatus('toString'), 'configured');
});

test('probeWith resolves XDG file auth paths and preserves legacy config dirs', async () => {
  const authPolicy = {
    allowed: ['api-key' as const],
    orchestratorConsumerOAuth: 'allowed' as const,
    requiresUnmodifiedBinary: false,
  };
  const checkedPaths: string[] = [];
  const ctxFor = (env: Record<string, string>, existing: readonly string[]): AdapterCtx =>
    makeFakeCtx({
      which: async () => '/usr/bin/tool',
      env: () => env,
      fs: {
        ...makeFakeCtx().fs,
        exists: async (path) => {
          checkedPaths.push(path);
          return existing.includes(path);
        },
        read: async (path) => {
          if (!existing.includes(path)) throw new Error('ENOENT');
          return '{"token":"x"}';
        },
      },
    });
  const fileSpec = (extra: {
    path: string;
    configDirEnv?: string;
    xdg?: 'config' | 'data';
  }): ProbeAuthSpec => ({
    kind: 'file',
    nonEmptyJson: true,
    ...extra,
  });
  const probe = (ctx: AdapterCtx, auth: ProbeAuthSpec) =>
    probeWith(ctx, { binary: 'tool', auth }, authPolicy)();

  const explicitXdg = await probe(
    ctxFor({ HOME: '/home/user', XDG_DATA_HOME: '/data/xdg' }, ['/data/xdg/opencode/auth.json']),
    fileSpec({ path: 'opencode/auth.json', xdg: 'data' }),
  );
  assert.equal(explicitXdg.installed, true);
  if (explicitXdg.installed) {
    assert.deepEqual(explicitXdg.auth, { state: 'authenticated', mode: 'api-key' });
  }
  assert.ok(checkedPaths.includes('/data/xdg/opencode/auth.json'));
  assert.equal(
    checkedPaths.some((path) => path.includes('/share/opencode/auth.json')),
    false,
  );

  checkedPaths.length = 0;
  const isolated = await probe(
    ctxFor({ HOME: '/home/user', XDG_DATA_HOME: '/data/xdg' }, [
      '/home/user/.local/share/opencode/auth.json',
      '/data/xdg/share/opencode/auth.json',
    ]),
    fileSpec({ path: 'opencode/auth.json', xdg: 'data' }),
  );
  assert.equal(isolated.installed, true);
  if (isolated.installed) assert.equal(isolated.auth.state, 'unauthenticated');
  assert.deepEqual(checkedPaths, ['/data/xdg/opencode/auth.json']);

  checkedPaths.length = 0;
  const homeFallback = await probe(
    ctxFor({ HOME: '/home/user' }, ['/home/user/.local/share/opencode/auth.json']),
    fileSpec({ path: 'opencode/auth.json', xdg: 'data' }),
  );
  assert.equal(homeFallback.installed, true);
  if (homeFallback.installed) assert.equal(homeFallback.auth.state, 'authenticated');
  assert.deepEqual(checkedPaths, ['/home/user/.local/share/opencode/auth.json']);

  checkedPaths.length = 0;
  const blankXdg = await probe(
    ctxFor({ HOME: '/home/user', XDG_DATA_HOME: '   ' }, ['/home/user/.local/share/opencode/auth.json']),
    fileSpec({ path: 'opencode/auth.json', xdg: 'data' }),
  );
  assert.equal(blankXdg.installed, true);
  if (blankXdg.installed) assert.equal(blankXdg.auth.state, 'authenticated');
  assert.deepEqual(checkedPaths, ['/home/user/.local/share/opencode/auth.json']);

  checkedPaths.length = 0;
  const legacyXdg = await probe(
    ctxFor({ HOME: '/home/user', XDG_DATA_HOME: '/data/xdg' }, ['/data/xdg/opencode/auth.json']),
    fileSpec({ path: '~/.local/share/opencode/auth.json', configDirEnv: 'XDG_DATA_HOME' }),
  );
  assert.equal(legacyXdg.installed, true);
  if (legacyXdg.installed) assert.equal(legacyXdg.auth.state, 'authenticated');
  assert.deepEqual(checkedPaths, ['/data/xdg/opencode/auth.json']);

  checkedPaths.length = 0;
  const xdgConfig = await probe(
    ctxFor({ HOME: '/home/user', XDG_CONFIG_HOME: '/data/cfg' }, ['/data/cfg/tool/auth.json']),
    fileSpec({ path: 'tool/auth.json', xdg: 'config' }),
  );
  assert.equal(xdgConfig.installed, true);
  if (xdgConfig.installed) assert.equal(xdgConfig.auth.state, 'authenticated');
  assert.deepEqual(checkedPaths, ['/data/cfg/tool/auth.json']);

  checkedPaths.length = 0;
  const legacyConfig = await probe(
    ctxFor({ HOME: '/home/user', TOOL_HOME: '/custom/tool' }, ['/custom/tool/auth.json']),
    fileSpec({ path: '~/.tool/auth.json', configDirEnv: 'TOOL_HOME' }),
  );
  assert.equal(legacyConfig.installed, true);
  if (legacyConfig.installed) assert.equal(legacyConfig.auth.state, 'authenticated');
  assert.deepEqual(checkedPaths, ['/custom/tool/auth.json']);

  assert.equal(xdgConfigHome({ XDG_CONFIG_HOME: ' /data/cfg ' }, '/home/user'), '/data/cfg');
  assert.equal(xdgConfigHome({}, '/home/user'), join('/home/user', '.config'));
  assert.equal(xdgDataHome({ XDG_DATA_HOME: '  ' }, '/home/user'), join('/home/user', '.local', 'share'));
  assert.equal(xdgDataHome({ HOME: '/env/home' }), join('/env/home', '.local', 'share'));
});
