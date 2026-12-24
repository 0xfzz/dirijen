/**
 * The data layer, after the switch to TypeScript.
 *
 * This file used to test a TOML parser and a jq-lite expression engine. Both are
 * gone: a spec reads a field with a function and declares a launch flag as an
 * object. So these tests now cover exactly what replaced them —
 * `get`/`str`/`num`/`obj`, `compileRules` (the one mapper), `checkRules` (the one
 * thing a function rule set can still be statically wrong about), and
 * `pushArg`/`buildLaunch` (where a dangling flag once broke a real CLI).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionBinding, RunOptions } from '@dirijen/protocol/adapter';
import {
  attentionFor,
  buildLaunch,
  capabilitiesFor,
  checkRules,
  compileRules,
  get,
  num,
  obj,
  pushArg,
  type StreamRule,
  str,
  validateSpec,
} from '../src/index.ts';

const NO_ASK: AttentionBinding = {
  canAsk: false,
  interactive: false,
  onNoAnswer: 'deny',
};

const mapper = (rules: StreamRule[], extra: { structured?: boolean } = {}) =>
  compileRules(rules, {
    format: 'ndjson',
    structured: extra.structured ?? false,
    attention: NO_ASK,
    cwd: '/tmp/dj',
  });

// --- reads ------------------------------------------------------------------

test('get — nested reads, arrays by index, undefined for any missing link', () => {
  const payload = {
    type: 'assistant',
    message: { content: [{ type: 'text', text: 'hi' }] },
    usage: { in: 10 },
  };
  assert.equal(get(payload, 'type'), 'assistant');
  assert.equal(get(payload, 'message', 'content', 0, 'text'), 'hi');
  assert.equal(get(payload, 'usage', 'in'), 10);
  assert.equal(get(payload, 'nope', 'deep'), undefined);
  assert.equal(get(payload, 'type', 'nope'), undefined, 'a scalar has no children');
  assert.equal(get(payload, 'message', 'content', 9, 'text'), undefined, 'out of range');
});

test('str/num/obj — narrow a value, never coerce it', () => {
  assert.equal(str('x'), 'x');
  assert.equal(str(''), undefined, 'empty is absent');
  assert.equal(str(7), undefined, 'a number is not a string');
  assert.equal(num(7), 7);
  assert.equal(num(Number.NaN), undefined);
  assert.equal(num('7'), undefined);
  assert.deepEqual(obj({ a: 1 }), { a: 1 });
  assert.equal(obj([1]), undefined, 'an array is not an object');
  assert.equal(obj(null), undefined);
});

// --- the mapper -------------------------------------------------------------

test('mapper — unparseable or non-object lines become raw, never dropped', async () => {
  // A rule with a predicate, so a non-matching object is a real "unmatched" case.
  const map = mapper([
    { event: 'text.delta', when: (l) => l['type'] === 'text', set: { text: (l) => str(l['text']) } },
  ]);
  assert.deepEqual(await map('not json'), [{ type: 'raw', transport: 'exec', payload: 'not json' }]);
  assert.deepEqual(await map('[1,2]'), [{ type: 'raw', transport: 'exec', payload: [1, 2] }]);
  assert.deepEqual(await map('{"other":1}'), [{ type: 'raw', transport: 'exec', payload: { other: 1 } }]);
});

test('mapper — drop removes recognised noise; first match wins', async () => {
  const map = mapper([
    { event: 'drop', when: (l) => l['type'] === 'noise' },
    { event: 'text.delta', set: { text: (l) => str(l['text']) } },
  ]);
  assert.deepEqual(await map('{"type":"noise"}'), []);
  assert.deepEqual(await map('{"type":"other","text":"hi"}'), [{ type: 'text.delta', text: 'hi' }]);
});

test('mapper — rate-limit windows ride side-band, even on a dropped line', async () => {
  const map = compileRules(
    [
      { event: 'drop', when: (l) => l['type'] === 'quota_notice' },
      { event: 'text.delta', when: (l) => l['type'] === 'text', set: { text: (l) => str(l['text']) } },
    ],
    {
      format: 'ndjson',
      structured: false,
      attention: NO_ASK,
      cwd: '/tmp/dj',
      quota: (l) =>
        l['type'] === 'quota_notice' || l['type'] === 'text'
          ? [{ status: 'allowed', windowSeconds: 18_000, usedPercent: 40 }]
          : undefined,
    },
  );
  // The dropped line has no primary event, but its quota window is not noise.
  assert.deepEqual(await map('{"type":"quota_notice"}'), [
    { type: 'quota', status: 'allowed', windowSeconds: 18_000, usedPercent: 40 },
  ]);
  assert.deepEqual(await map('{"type":"text","text":"hi"}'), [
    { type: 'text.delta', text: 'hi' },
    { type: 'quota', status: 'allowed', windowSeconds: 18_000, usedPercent: 40 },
  ]);
});

test('mapper — a dotted key builds a nested object (usage rides on turn.completed)', async () => {
  const map = mapper([
    {
      event: 'turn.completed',
      when: (l) => l['type'] === 'done',
      set: {
        stopReason: () => 'end_turn',
        'usage.inputTokens': (l) => num(get(l, 'usage', 'in')),
        'usage.outputTokens': (l) => num(get(l, 'usage', 'out')),
      },
    },
  ]);
  assert.deepEqual(await map('{"type":"done","usage":{"in":10,"out":4}}'), [
    { type: 'turn.completed', stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 4 } },
  ]);
});

test('mapper — a session id falls back to the resume id, then cwd', async () => {
  const rules: StreamRule[] = [{ event: 'session.started', when: (l) => l['type'] === 'init', set: {} }];

  const resumed = compileRules(rules, {
    format: 'ndjson',
    structured: false,
    attention: NO_ASK,
    cwd: '/tmp/dj',
    resume: 'r-1',
  });
  assert.deepEqual(await resumed('{"type":"init"}'), [
    { type: 'session.started', sessionId: 'r-1', cwd: '/tmp/dj' },
  ]);

  const fresh = compileRules(rules, {
    format: 'ndjson',
    structured: false,
    attention: NO_ASK,
    cwd: '/tmp/dj',
  });
  assert.deepEqual(await fresh('{"type":"init"}'), [
    { type: 'session.started', sessionId: '/tmp/dj', cwd: '/tmp/dj' },
  ]);
});

test('mapper — an ask is only delivered when the adapter can actually ask (C11)', async () => {
  const ask = '{"type":"permission_request","id":"p1","title":"Run?"}';

  // Cannot ask: the line is raw, never an undeliverable request.
  assert.deepEqual(await mapper([])(ask), [
    { type: 'raw', transport: 'exec', payload: { type: 'permission_request', id: 'p1', title: 'Run?' } },
  ]);

  // Can ask: core raises it and the outcome is written back to the harness.
  const sent: string[] = [];
  const map = compileRules([], {
    format: 'ndjson',
    structured: true,
    attention: {
      canAsk: true,
      interactive: true,
      onNoAnswer: 'deny',
      onRequest: async () => ({ type: 'approved' }),
    },
  });
  assert.deepEqual(await map(ask, (data) => sent.push(data)), [], 'returning it again would double-raise');
  assert.match(sent[0] as string, /"type":"permission_response"/);
  assert.match(sent[0] as string, /"approved"/);
});

test('mapper — text format emits the raw line as a delta', async () => {
  const map = compileRules([], { format: 'text', structured: false, attention: NO_ASK });
  assert.deepEqual(await map('plain words\n'), [{ type: 'text.delta', text: 'plain words\n' }]);
  assert.deepEqual(await map('  \n'), []);
});

test('mapper — a usage side-band rides on a line that already emitted an event', async () => {
  // Some harnesses report the window on a line that already means "text" or
  // "tool call". One line yields ONE primary event, so the reading is emitted
  // beside it instead of stealing the slot.
  const map = compileRules(
    [{ event: 'text.delta', when: (l) => l['type'] === 'chunk', set: { text: (l) => str(l['text']) } }],
    {
      format: 'ndjson',
      structured: false,
      attention: NO_ASK,
      usage: (line) =>
        typeof line['context'] === 'number'
          ? {
              contextTokens: line['context'],
              ...(typeof line['window'] === 'number' ? { contextWindow: line['window'] } : {}),
            }
          : undefined,
    },
  );

  assert.deepEqual(await map('{"type":"chunk","text":"hi","context":29396,"window":1000000}'), [
    { type: 'text.delta', text: 'hi' },
    { type: 'usage', contextTokens: 29396, contextWindow: 1000000 },
  ]);
});

test('mapper — a usage side-band also rides on a line no rule consumed', async () => {
  // The frames we have NOT mapped are exactly where a naive side-band would
  // drop telemetry: the fallback is `raw`, and the reading must still arrive.
  const map = compileRules([], {
    format: 'ndjson',
    structured: false,
    attention: NO_ASK,
    usage: (line) => (typeof line['context'] === 'number' ? { contextTokens: line['context'] } : undefined),
  });

  assert.deepEqual(await map('{"type":"telemetry","context":7}'), [
    { type: 'raw', transport: 'exec', payload: { type: 'telemetry', context: 7 } },
    { type: 'usage', contextTokens: 7 },
  ]);
});

test('mapper — a line with no reading reports nothing, and text format never reads JSON', async () => {
  const map = compileRules([], {
    format: 'ndjson',
    structured: false,
    attention: NO_ASK,
    usage: (line) => (typeof line['context'] === 'number' ? { contextTokens: line['context'] } : undefined),
  });
  assert.deepEqual(await map('{"type":"chunk","text":"hi"}'), [
    { type: 'raw', transport: 'exec', payload: { type: 'chunk', text: 'hi' } },
  ]);

  const text = compileRules([], {
    format: 'text',
    structured: false,
    attention: NO_ASK,
    usage: () => ({ contextTokens: 1 }),
  });
  assert.deepEqual(await text('plain\n'), [{ type: 'text.delta', text: 'plain\n' }]);
});

// --- the one static rule check ---------------------------------------------

test('checkRules — an unconditional rule swallows everything after it', () => {
  assert.throws(
    () =>
      checkRules(
        [
          { event: 'text.delta', set: {} },
          { event: 'turn.completed', when: (l) => l['type'] === 'done', set: {} },
        ],
        'adapters.x',
      ),
    (error: unknown) =>
      error instanceof Error &&
      /adapters\.x\.rules\[0\]: rule 'turn\.completed' is unreachable/.test(error.message),
  );

  // Allowed: an unconditional `drop` (intentional catch-all) and an unconditional
  // rule in last position are both fine.
  assert.doesNotThrow(() =>
    checkRules(
      [{ event: 'drop' }, { event: 'text.delta', when: (l) => l['type'] === 't', set: {} }],
      'adapters.x',
    ),
  );
  assert.doesNotThrow(() =>
    checkRules(
      [{ event: 'text.delta', when: (l) => l['type'] === 't', set: {} }, { event: 'raw' }],
      'adapters.x',
    ),
  );
});

// --- argv -------------------------------------------------------------------

test('pushArg — a missing optional value emits ZERO tokens (no dangling flag)', () => {
  // This exact bug made a real CLI report "unrecognized model (--add-dir)": the flag
  // was pushed, then the value check bailed, so `--model` ate the next flag.
  const argv: string[] = [];
  pushArg(argv, { flag: '--model' }, undefined);
  pushArg(argv, { flag: '--add-dir', repeat: true }, []);
  assert.deepEqual(argv, []);

  pushArg(argv, { flag: '--model' }, 'm-1');
  pushArg(argv, { flag: '--add-dir', repeat: true }, ['/a', '/b']);
  assert.deepEqual(argv, ['--model', 'm-1', '--add-dir', '/a', '--add-dir', '/b']);
});

test('pushArg — a literal subcommand value (`tool exec resume <id>`)', () => {
  const argv: string[] = ['tool', 'exec', '--json'];
  pushArg(argv, { value: 'resume' }, 'abc');
  assert.deepEqual(argv, ['tool', 'exec', '--json', 'resume', 'abc']);
});

test('buildLaunch — prompt encoding, resume, model and permissions', () => {
  const spec = {
    launch: {
      argv: ['x', 'run'],
      prompt: { via: 'stdin' as const, format: 'json' as const },
      resume: { flag: '--continue' },
      model: { flag: '--model' },
      permissionMode: { flag: '--mode' },
    },
    permissions: { modes: { ask: 'readonly' } },
    attention: { structured: false },
  };
  const opts = {
    sessionId: 's',
    cwd: '/tmp',
    prompt: 'hi',
    model: 'm',
    permissionMode: 'ask',
    resume: 'n1',
  } as RunOptions;
  const launch = buildLaunch(spec, opts);

  assert.deepEqual(launch.argv, ['x', 'run', '--continue', 'n1', '--model', 'm', '--mode', 'readonly']);
  assert.equal(launch.stdin, `${JSON.stringify({ type: 'prompt', text: 'hi' })}\n`);
  assert.equal(launch.keepStdinOpen, false, 'a non-structured harness needs no open stdin');
});

test('buildLaunch — a structured harness keeps stdin open so it can be answered', () => {
  const launch = buildLaunch(
    { launch: { argv: ['x'], prompt: { via: 'stdin' as const } }, attention: { structured: true } },
    { sessionId: 's', cwd: '/tmp', prompt: 'hi' } as RunOptions,
  );
  assert.equal(launch.stdin, 'hi\n', 'text encoding by default');
  assert.equal(launch.keepStdinOpen, true);
});

// --- spec validation --------------------------------------------------------

test('validateSpec — a non-structured adapter must declare what happens with no answer', () => {
  assert.throws(() => validateSpec({ id: 'x', attention: { structured: false } }), /onNoAnswer/);
  assert.doesNotThrow(() => validateSpec({ id: 'x', attention: { structured: false, onNoAnswer: 'deny' } }));
  assert.doesNotThrow(() => validateSpec({ id: 'x', attention: { structured: true } }));
});

test('validateSpec — the id is the binary name, lowercased', () => {
  assert.throws(() => validateSpec({ id: 'MyTool' }), /lowercase slug/);
  assert.doesNotThrow(() => validateSpec({ id: 'my-tool' }));
});

test('adapter metadata — capabilities and attention are derived, not declared twice', () => {
  assert.deepEqual(attentionFor(undefined), {
    structured: false,
    kinds: ['permission'],
    outcomes: [],
    persistence: 'none',
    policyBinding: false,
    policyIntercept: false,
  });

  const structured = attentionFor({ structured: true, kinds: ['permission', 'question'] });
  assert.equal(structured.structured, true);
  assert.ok(structured.outcomes.includes('selected'));
  assert.equal(structured.policyIntercept, true, 'a structured harness is interceptable by default');

  assert.equal(capabilitiesFor({}, { selectModel: true }).selectModel, true);
});
