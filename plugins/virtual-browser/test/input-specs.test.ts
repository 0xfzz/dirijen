import assert from 'node:assert/strict';
import { test } from 'node:test';
import { v } from '@dirijen/web-sdk/server';
import {
  applyBrowserInput,
  encodeBrowserInput,
  INPUT_SPECS,
  parseBrowserInput,
  type BrowserInputContext,
  type BrowserInputEvent,
} from '../src/input-specs.ts';
import {
  createInputRegistry,
  defineInputSpec,
  inputParseFailure,
  type InputParseResult,
} from '@dirijen/plugin-annotation';
import { createFakeHost } from './fake-host.ts';

const CLAMP_MAX_X = 1279;
const CLAMP_MAX_Y = 799;

function makeContext(): {
  readonly context: BrowserInputContext;
  readonly calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }>;
} {
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  return {
    calls,
    context: {
      dispatchPage: async (method, params) => {
        calls.push({ method, params });
        return {};
      },
      clampX: (x) => Math.min(CLAMP_MAX_X, Math.max(0, Math.round(x))),
      clampY: (y) => Math.min(CLAMP_MAX_Y, Math.max(0, Math.round(y))),
    },
  };
}

test('browser input specs round-trip every variant through encode and parse', () => {
  const cases: readonly BrowserInputEvent[] = [
    { type: 'mouse', action: 'move', x: 10, y: 20 },
    { type: 'mouse', action: 'down', x: 10, y: 20, button: 'right', clickCount: 2 },
    { type: 'mouse', action: 'up', x: 10, y: 20, button: 'left', clickCount: 1 },
    { type: 'wheel', x: 100, y: 200, deltaX: -40, deltaY: 120 },
    { type: 'key', key: 'a', control: true, shift: true },
    { type: 'key', key: 'Enter' },
    { type: 'text', text: 'hello' },
    { type: 'text', text: '' },
  ];
  for (const event of cases) {
    const wire = encodeBrowserInput(event);
    const parsed = parseBrowserInput(v, wire);
    assert.equal(parsed.ok, true, JSON.stringify({ event, wire, parsed }));
    if (parsed.ok) assert.deepEqual(parsed.event, event, `round-trip ${event.type}`);
  }
});

test('browser input parse keeps legacy defaults and validation messages', () => {
  assert.deepEqual(parseBrowserInput(v, { type: 'mouse' }), {
    ok: true,
    event: { type: 'mouse', action: 'move', x: 0, y: 0 },
  });
  assert.deepEqual(parseBrowserInput(v, { type: 'wheel' }), {
    ok: true,
    event: { type: 'wheel', x: 0, y: 0, deltaX: 0, deltaY: 0 },
  });
  assert.deepEqual(parseBrowserInput(v, { type: 'text' }), {
    ok: true,
    event: { type: 'text', text: '' },
  });
  assert.deepEqual(parseBrowserInput(v, { type: 'key' }), {
    ok: false,
    error: 'key input requires a key',
  });
  assert.deepEqual(parseBrowserInput(v, { type: 'key', key: '' }), {
    ok: false,
    error: 'key input requires a key',
  });
});

test('browser input apply emits the same CDP calls for each variant', async () => {
  {
    const { context, calls } = makeContext();
    await applyBrowserInput(
      { type: 'mouse', action: 'down', x: 2000, y: -3, button: 'right', clickCount: 2 },
      context,
    );
    assert.deepEqual(calls, [
      {
        method: 'Input.dispatchMouseEvent',
        params: {
          type: 'mousePressed',
          x: CLAMP_MAX_X,
          y: 0,
          button: 'right',
          clickCount: 2,
        },
      },
    ]);
  }
  {
    const { context, calls } = makeContext();
    await applyBrowserInput({ type: 'mouse', action: 'move', x: 10, y: 20 }, context);
    assert.deepEqual(calls[0], {
      method: 'Input.dispatchMouseEvent',
      params: { type: 'mouseMoved', x: 10, y: 20, button: 'left', clickCount: 1 },
    });
  }
  {
    const { context, calls } = makeContext();
    await applyBrowserInput(
      { type: 'wheel', x: 100, y: 200, deltaX: -40, deltaY: 120 },
      context,
    );
    assert.deepEqual(calls, [
      {
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mouseWheel', x: 100, y: 200, deltaX: -40, deltaY: 120 },
      },
    ]);
  }
  {
    const { context, calls } = makeContext();
    await applyBrowserInput(
      { type: 'key', key: 'a', control: true, shift: true },
      context,
    );
    assert.deepEqual(calls, [
      {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'keyDown',
          key: 'a',
          code: 'KeyA',
          windowsVirtualKeyCode: 65,
          modifiers: 2 | 8,
          text: 'a',
          unmodifiedText: 'a',
        },
      },
      {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'keyUp',
          key: 'a',
          code: 'KeyA',
          windowsVirtualKeyCode: 65,
          modifiers: 2 | 8,
        },
      },
    ]);
  }
  {
    const { context, calls } = makeContext();
    await applyBrowserInput({ type: 'key', key: 'Enter' }, context);
    assert.deepEqual(calls, [
      {
        method: 'Input.dispatchKeyEvent',
        params: { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
      },
      {
        method: 'Input.dispatchKeyEvent',
        params: { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
      },
    ]);
  }
  {
    const { context, calls } = makeContext();
    await applyBrowserInput({ type: 'text', text: 'hello' }, context);
    assert.deepEqual(calls, [{ method: 'Input.insertText', params: { text: 'hello' } }]);
    await applyBrowserInput({ type: 'text', text: '' }, context);
    assert.equal(calls.length, 1, 'empty text does not dispatch');
  }
});

test('browser input registry accepts a data-driven synthetic variant', async () => {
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
  assert.deepEqual(registry.types, ['mouse', 'wheel', 'key', 'text', 'ping']);
  const parsed = registry.parse(v, { type: 'ping' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok || parsed.event.type !== 'ping') assert.fail('expected ping event');
  assert.deepEqual(registry.encode(parsed.event), { type: 'ping', value: 7 });
  const seen: number[] = [];
  await registry.apply(parsed.event, { seen });
  assert.deepEqual(seen, [7]);
});

test('browser input registry rejects unknown and malformed variants deterministically', async () => {
  assert.deepEqual(parseBrowserInput(v, { type: 'ghost' }), {
    ok: false,
    error: "Unknown input type 'ghost'.",
  });
  assert.deepEqual(parseBrowserInput(v, { type: '' }), {
    ok: false,
    error: "'type' is required.",
  });
  assert.deepEqual(parseBrowserInput(v, null), {
    ok: false,
    error: 'Input body must be an object.',
  });

  const ghost = { type: 'ghost' } as unknown as BrowserInputEvent;
  assert.throws(() => encodeBrowserInput(ghost), /Unknown input type 'ghost'/);
  const { context } = makeContext();
  await assert.rejects(() => applyBrowserInput(ghost, context), /Unknown input type 'ghost'/);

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

test('browser input routes keep 400 validation and 409 stopped status behavior', async () => {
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

  const missingKey = await postInput({ type: 'key' });
  assert.equal(missingKey.status, 400);
  const missingKeyBody = (await missingKey.json()) as { error: { code: string; message: string } };
  assert.equal(missingKeyBody.error.code, 'INVALID_BODY');
  assert.equal(missingKeyBody.error.message, 'key input requires a key');

  const unknownType = await postInput({ type: 'ghost' });
  assert.equal(unknownType.status, 400);
  const unknownBody = (await unknownType.json()) as { error: { code: string } };
  assert.equal(unknownBody.error.code, 'INVALID_BODY');

  const stopped = await postInput({ type: 'text', text: 'hello' });
  assert.equal(stopped.status, 409);
  const stoppedBody = (await stopped.json()) as { error: { code: string } };
  assert.equal(stoppedBody.error.code, 'CONFLICT');

  await onStop(ctx);
});
