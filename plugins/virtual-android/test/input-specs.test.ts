import assert from 'node:assert/strict';
import { test } from 'node:test';
import { v } from '@dirijen/web-sdk/server';
import {
  applyAndroidInput,
  encodeAndroidInput,
  INPUT_SPECS,
  parseAndroidInput,
  type AndroidInputAction,
  type AndroidInputContext,
  type AndroidInputEvent,
  type AndroidKeyInput,
  type AndroidNavAction,
} from '../src/input-specs.ts';
import {
  createInputRegistry,
  defineInputSpec,
  inputParseFailure,
  type InputParseResult,
} from '@dirijen/plugin-annotation';
import { createFakeHost } from './fake-host.ts';

interface TouchCall {
  readonly action: AndroidInputAction;
  readonly x: number;
  readonly y: number;
  readonly pointerId: number | undefined;
}

interface KeyCall {
  readonly action: 'down' | 'up';
  readonly keycode: number;
  readonly repeat: number | undefined;
  readonly metastate: number | undefined;
}

function makeContext(): {
  readonly context: AndroidInputContext;
  readonly touches: TouchCall[];
  readonly scrolls: Array<{
    readonly x: number;
    readonly y: number;
    readonly deltaX: number;
    readonly deltaY: number;
  }>;
  readonly keys: KeyCall[];
  readonly texts: string[];
  readonly sleeps: number[];
} {
  const touches: TouchCall[] = [];
  const scrolls: Array<{
    readonly x: number;
    readonly y: number;
    readonly deltaX: number;
    readonly deltaY: number;
  }> = [];
  const keys: KeyCall[] = [];
  const texts: string[] = [];
  const sleeps: number[] = [];
  const navKeycodes: Record<AndroidNavAction, number> = {
    back: 4,
    home: 3,
    'app-switch': 187,
    power: 26,
  };
  return {
    touches,
    scrolls,
    keys,
    texts,
    sleeps,
    context: {
      sendTouch: (action, x, y, pointerId) => {
        touches.push({ action, x, y, pointerId });
      },
      sendScroll: (x, y, deltaX, deltaY) => {
        scrolls.push({ x, y, deltaX, deltaY });
      },
      sendKeycode: (action, keycode, repeat, metastate) => {
        keys.push({ action, keycode, repeat, metastate });
      },
      sendText: (text) => {
        texts.push(text);
      },
      keycodeForName: (key) => {
        if (key === 'Enter') return 66;
        if (/^[a-z]$/.test(key)) return 29 + key.charCodeAt(0) - 'a'.charCodeAt(0);
        return undefined;
      },
      navigationKeycode: (action) => navKeycodes[action],
      metastate: (event: AndroidKeyInput) => {
        let state = 0;
        if (event.shift === true) state |= 1 | 64;
        if (event.alt === true) state |= 2 | 16;
        if (event.control === true) state |= 4096 | 8192;
        if (event.meta === true) state |= 65536 | 131072;
        return state;
      },
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    },
  };
}

test('android input specs round-trip every variant through encode and parse', () => {
  const cases: readonly AndroidInputEvent[] = [
    { type: 'touch', action: 'down', x: 10, y: 20, pointerId: 7 },
    { type: 'touch', action: 'up', x: 10, y: 20 },
    { type: 'tap', x: 100, y: 200 },
    {
      type: 'swipe',
      from: { x: 0, y: 0 },
      to: { x: 400, y: 200 },
      durationMs: 64,
    },
    { type: 'swipe', from: { x: 10, y: 20 }, to: { x: 30, y: 40 } },
    { type: 'scroll', x: 50, y: 60, deltaX: -80, deltaY: 120 },
    {
      type: 'key',
      action: 'down',
      key: 'a',
      text: 'a',
      control: true,
      shift: true,
      repeat: 2,
    },
    { type: 'key', action: 'up', keycode: 66 },
    { type: 'key', action: 'down', key: 'Enter' },
    { type: 'nav', action: 'back' },
    { type: 'nav', action: 'home' },
    { type: 'nav', action: 'app-switch' },
    { type: 'nav', action: 'power' },
  ];
  for (const event of cases) {
    const wire = encodeAndroidInput(event);
    const parsed = parseAndroidInput(v, wire);
    assert.equal(parsed.ok, true, JSON.stringify({ event, wire, parsed }));
    if (parsed.ok) assert.deepEqual(parsed.event, event, `round-trip ${event.type}`);
  }
});

test('android input parse keeps legacy validation messages', () => {
  assert.deepEqual(parseAndroidInput(v, { type: 'touch', x: 1, y: 2 }), {
    ok: false,
    error: "touch requires action 'down', 'move', or 'up'.",
  });
  assert.deepEqual(parseAndroidInput(v, { type: 'touch', action: 'down' }), {
    ok: false,
    error: "'x' is required.",
  });
  assert.deepEqual(parseAndroidInput(v, { type: 'tap', x: 1 }), {
    ok: false,
    error: "'y' is required.",
  });
  assert.deepEqual(parseAndroidInput(v, { type: 'swipe', from: { x: 1, y: 2 } }), {
    ok: false,
    error: "swipe requires 'from' and 'to' points.",
  });
  assert.deepEqual(parseAndroidInput(v, { type: 'scroll', x: 1, y: 2, deltaY: 3 }), {
    ok: false,
    error: "'deltaX' is required.",
  });
  assert.deepEqual(parseAndroidInput(v, { type: 'key' }), {
    ok: false,
    error: "key requires action 'down' or 'up'.",
  });
  assert.deepEqual(parseAndroidInput(v, { type: 'key', action: 'down' }), {
    ok: false,
    error: "key requires 'key', 'keycode', or 'text'.",
  });
  assert.deepEqual(parseAndroidInput(v, { type: 'nav', action: 'menu' }), {
    ok: false,
    error: "nav requires action 'back', 'home', 'app-switch', or 'power'.",
  });
  const malformed = parseAndroidInput(v, { type: 'swipe', from: { x: 1 }, to: { x: 3, y: 4 } });
  assert.equal(malformed.ok, false);
  if (!malformed.ok) assert.match(malformed.error, /from\.y/);
});

test('android input apply emits the same touch, scroll, key, and nav actions', async () => {
  {
    const { context, touches } = makeContext();
    await applyAndroidInput({ type: 'touch', action: 'move', x: 10, y: 20, pointerId: 9 }, context);
    assert.deepEqual(touches, [{ action: 'move', x: 10, y: 20, pointerId: 9 }]);
  }
  {
    const { context, touches, sleeps } = makeContext();
    await applyAndroidInput({ type: 'tap', x: 100, y: 200 }, context);
    assert.deepEqual(touches, [
      { action: 'down', x: 100, y: 200, pointerId: undefined },
      { action: 'up', x: 100, y: 200, pointerId: undefined },
    ]);
    assert.deepEqual(sleeps, [16]);
  }
  {
    const { context, touches, sleeps } = makeContext();
    await applyAndroidInput(
      {
        type: 'swipe',
        from: { x: 0, y: 0 },
        to: { x: 400, y: 200 },
        durationMs: 64,
      },
      context,
    );
    assert.deepEqual(touches, [
      { action: 'down', x: 0, y: 0, pointerId: undefined },
      { action: 'move', x: 100, y: 50, pointerId: undefined },
      { action: 'move', x: 200, y: 100, pointerId: undefined },
      { action: 'move', x: 300, y: 150, pointerId: undefined },
      { action: 'up', x: 400, y: 200, pointerId: undefined },
    ]);
    assert.deepEqual(sleeps, [16, 16, 16, 16]);
  }
  {
    const { context, scrolls } = makeContext();
    await applyAndroidInput(
      { type: 'scroll', x: 50, y: 60, deltaX: -80, deltaY: 120 },
      context,
    );
    assert.deepEqual(scrolls, [{ x: 50, y: 60, deltaX: -80, deltaY: 120 }]);
  }
  {
    const { context, texts, keys } = makeContext();
    await applyAndroidInput({ type: 'key', action: 'down', text: 'hello' }, context);
    assert.deepEqual(texts, ['hello']);
    assert.deepEqual(keys, []);

    await applyAndroidInput(
      { type: 'key', action: 'down', keycode: 66, repeat: 2, shift: true },
      context,
    );
    assert.deepEqual(keys, [{ action: 'down', keycode: 66, repeat: 2, metastate: 1 | 64 }]);
  }
  {
    const { context, keys, texts } = makeContext();
    await applyAndroidInput({ type: 'key', action: 'up', key: 'Enter' }, context);
    assert.deepEqual(keys, [{ action: 'up', keycode: 66, repeat: 0, metastate: 0 }]);
    await applyAndroidInput({ type: 'key', action: 'down', key: '!' }, context);
    assert.deepEqual(texts, ['!']);
  }
  {
    const { context, keys } = makeContext();
    await applyAndroidInput({ type: 'nav', action: 'back' }, context);
    assert.deepEqual(keys, [
      { action: 'down', keycode: 4, repeat: 0, metastate: 0 },
      { action: 'up', keycode: 4, repeat: 0, metastate: 0 },
    ]);
    await assert.rejects(
      async () => applyAndroidInput({ type: 'key', action: 'down', key: 'F13' }, context),
      /Unsupported Android key 'F13'/,
    );
  }
});

test('android input registry accepts a data-driven synthetic variant', async () => {
  const pingSpec = defineInputSpec({
    type: 'ping',
    schema: (lib) =>
      lib.object({
        type: lib.literal('ping'),
        value: lib.optional(lib.number()),
      }),
    parse: (parsed): InputParseResult<{ readonly type: 'ping'; readonly value: number }> => {
      if (!parsed.success) return inputParseFailure(parsed.issues);
      return { ok: true, event: { type: 'ping', value: parsed.output.value ?? 7 } };
    },
    encode: (event) => ({ type: event.type, value: event.value }),
    apply: (event, context: { readonly seen: number[] }) => {
      context.seen.push(event.value);
    },
  });
  const registry = createInputRegistry({ ...INPUT_SPECS, ping: pingSpec });
  assert.deepEqual(registry.types, ['touch', 'tap', 'swipe', 'scroll', 'key', 'nav', 'ping']);
  const parsed = registry.parse(v, { type: 'ping' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok || parsed.event.type !== 'ping') assert.fail('expected ping event');
  assert.deepEqual(registry.encode(parsed.event), { type: 'ping', value: 7 });
  const seen: number[] = [];
  await registry.apply(parsed.event, { seen });
  assert.deepEqual(seen, [7]);
});

test('android input registry rejects unknown and malformed variants deterministically', async () => {
  assert.deepEqual(parseAndroidInput(v, { type: 'ghost' }), {
    ok: false,
    error: "Unknown input type 'ghost'.",
  });
  assert.deepEqual(parseAndroidInput(v, { type: '' }), {
    ok: false,
    error: "'type' is required.",
  });
  assert.deepEqual(parseAndroidInput(v, null), {
    ok: false,
    error: 'Input body must be an object.',
  });

  const ghost = { type: 'ghost' } as unknown as AndroidInputEvent;
  assert.throws(() => encodeAndroidInput(ghost), /Unknown input type 'ghost'/);
  const { context } = makeContext();
  await assert.rejects(() => applyAndroidInput(ghost, context), /Unknown input type 'ghost'/);

  const mismatched = defineInputSpec({
    type: 'actual',
    schema: (lib) => lib.object({ type: lib.literal('actual') }),
    parse: (parsed): InputParseResult<{ readonly type: 'actual' }> => {
      if (!parsed.success) return inputParseFailure(parsed.issues);
      return { ok: true, event: { type: 'actual' } };
    },
    encode: (event) => ({ type: event.type }),
    apply: () => {},
  });
  assert.throws(
    () => createInputRegistry({ expected: mismatched }),
    /Input spec key 'expected' does not match type 'actual'/,
  );
});

test('android input routes keep 400 validation and 409 stopped status behavior', async () => {
  const { onStart, onStop } = await import('../src/server.ts');
  let mounted: { request: (path: string, init?: RequestInit) => Promise<Response> } | undefined;
  const ctx = {
    scopedDb: { settings: () => undefined },
    host: createFakeHost(),
    routes: {
      mount(_prefix: string, app: { request: (path: string, init?: RequestInit) => Promise<Response> }) {
        mounted = app;
      },
    },
  } as never;
  await onStart(ctx);
  assert.ok(mounted);
  const app = mounted;
  const postInput = (body: unknown) =>
    app.request('/input', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  const invalidNav = await postInput({ type: 'nav', action: 'menu' });
  assert.equal(invalidNav.status, 400);
  const invalidNavBody = (await invalidNav.json()) as {
    error: { code: string; message: string };
  };
  assert.equal(invalidNavBody.error.code, 'INVALID_BODY');
  assert.equal(
    invalidNavBody.error.message,
    "nav requires action 'back', 'home', 'app-switch', or 'power'.",
  );

  const unknownType = await postInput({ type: 'ghost' });
  assert.equal(unknownType.status, 400);
  const unknownBody = (await unknownType.json()) as { error: { code: string } };
  assert.equal(unknownBody.error.code, 'INVALID_BODY');

  const stopped = await postInput({ type: 'tap', x: 1, y: 2 });
  assert.equal(stopped.status, 409);
  const stoppedBody = (await stopped.json()) as { error: { code: string } };
  assert.equal(stoppedBody.error.code, 'CONFLICT');

  await onStop(ctx);
});
