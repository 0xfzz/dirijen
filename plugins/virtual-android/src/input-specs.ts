import {
  createInputRegistry,
  defineInputSpec,
  type InputParseResult,
  type InputValibot,
  inputParseFailure,
} from '@dirijen/plugin-annotation/server';

export type AndroidInputAction = 'down' | 'move' | 'up';

export type AndroidNavAction = 'back' | 'home' | 'app-switch' | 'power';

export interface AndroidTouchInput {
  readonly type: 'touch';
  readonly action: AndroidInputAction;
  readonly x: number;
  readonly y: number;
  readonly pointerId?: number | undefined;
}

export interface AndroidTapInput {
  readonly type: 'tap';
  readonly x: number;
  readonly y: number;
}

export interface AndroidSwipeInput {
  readonly type: 'swipe';
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
  readonly durationMs?: number | undefined;
}

export interface AndroidScrollInput {
  readonly type: 'scroll';
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
}

export interface AndroidKeyInput {
  readonly type: 'key';
  readonly action: 'down' | 'up';
  readonly key?: string | undefined;
  readonly keycode?: number | undefined;
  readonly text?: string | undefined;
  readonly control?: boolean | undefined;
  readonly alt?: boolean | undefined;
  readonly meta?: boolean | undefined;
  readonly shift?: boolean | undefined;
  readonly repeat?: number | undefined;
}

export interface AndroidNavInput {
  readonly type: 'nav';
  readonly action: AndroidNavAction;
}

export type AndroidInputEvent =
  | AndroidTouchInput
  | AndroidTapInput
  | AndroidSwipeInput
  | AndroidScrollInput
  | AndroidKeyInput
  | AndroidNavInput;

export type AndroidInputType = AndroidInputEvent['type'];

export const ANDROID_INPUT_TIMING = {
  stepMs: 16,
  maxDurationMs: 1_500,
} as const;

/** Narrow session port used by input specs so this registry stays client-safe. */
export interface AndroidInputContext {
  sendTouch(action: AndroidInputAction, x: number, y: number, pointerId?: number | undefined): void;
  sendScroll(x: number, y: number, deltaX: number, deltaY: number): void;
  sendKeycode(
    action: 'down' | 'up',
    keycode: number,
    repeat?: number | undefined,
    metastate?: number | undefined,
  ): void;
  sendText(text: string): void;
  keycodeForName(key: string): number | undefined;
  navigationKeycode(action: AndroidNavAction): number;
  metastate(event: AndroidKeyInput): number;
  sleep(ms: number): Promise<void>;
}

const fail = (error: string): InputParseResult<never> => ({ ok: false, error });

function requireFinite(
  value: number | undefined,
  name: string,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (value === undefined || !Number.isFinite(value)) {
    return { ok: false, error: `'${name}' is required.` };
  }
  return { ok: true, value };
}

function encodeKeyFlags(event: AndroidKeyInput): Record<string, unknown> {
  return {
    ...(event.key !== undefined ? { key: event.key } : {}),
    ...(event.keycode !== undefined ? { keycode: event.keycode } : {}),
    ...(event.text !== undefined ? { text: event.text } : {}),
    ...(event.control === true ? { control: true } : {}),
    ...(event.alt === true ? { alt: true } : {}),
    ...(event.meta === true ? { meta: true } : {}),
    ...(event.shift === true ? { shift: true } : {}),
    ...(event.repeat !== undefined ? { repeat: event.repeat } : {}),
  };
}

const touchSpec = defineInputSpec({
  type: 'touch',
  schema: (v) =>
    v.object({
      type: v.literal('touch'),
      action: v.optional(v.string()),
      x: v.optional(v.number()),
      y: v.optional(v.number()),
      pointerId: v.optional(v.number()),
    }),
  parse: (parsed): InputParseResult<AndroidTouchInput> => {
    if (!parsed.success) return inputParseFailure(parsed.issues);
    const body = parsed.output;
    const action = body.action;
    if (action !== 'down' && action !== 'move' && action !== 'up') {
      return fail("touch requires action 'down', 'move', or 'up'.");
    }
    const x = requireFinite(body.x, 'x');
    if (!x.ok) return x;
    const y = requireFinite(body.y, 'y');
    if (!y.ok) return y;
    return {
      ok: true,
      event: {
        type: 'touch',
        action,
        x: x.value,
        y: y.value,
        ...(body.pointerId !== undefined ? { pointerId: body.pointerId } : {}),
      },
    };
  },
  encode: (event) => ({
    type: event.type,
    action: event.action,
    x: event.x,
    y: event.y,
    ...(event.pointerId !== undefined ? { pointerId: event.pointerId } : {}),
  }),
  apply: (event, context: AndroidInputContext) => {
    context.sendTouch(event.action, event.x, event.y, event.pointerId);
  },
});

const tapSpec = defineInputSpec({
  type: 'tap',
  schema: (v) =>
    v.object({
      type: v.literal('tap'),
      x: v.optional(v.number()),
      y: v.optional(v.number()),
    }),
  parse: (parsed): InputParseResult<AndroidTapInput> => {
    if (!parsed.success) return inputParseFailure(parsed.issues);
    const body = parsed.output;
    const x = requireFinite(body.x, 'x');
    if (!x.ok) return x;
    const y = requireFinite(body.y, 'y');
    if (!y.ok) return y;
    return { ok: true, event: { type: 'tap', x: x.value, y: y.value } };
  },
  encode: (event) => ({ type: event.type, x: event.x, y: event.y }),
  apply: async (event, context: AndroidInputContext) => {
    context.sendTouch('down', event.x, event.y);
    await context.sleep(ANDROID_INPUT_TIMING.stepMs);
    context.sendTouch('up', event.x, event.y);
  },
});

const swipeSpec = defineInputSpec({
  type: 'swipe',
  schema: (v) =>
    v.object({
      type: v.literal('swipe'),
      from: v.optional(v.object({ x: v.number(), y: v.number() })),
      to: v.optional(v.object({ x: v.number(), y: v.number() })),
      durationMs: v.optional(v.number()),
    }),
  parse: (parsed): InputParseResult<AndroidSwipeInput> => {
    if (!parsed.success) return inputParseFailure(parsed.issues);
    const body = parsed.output;
    if (body.from === undefined || body.to === undefined) {
      return fail("swipe requires 'from' and 'to' points.");
    }
    const fromX = requireFinite(body.from.x, 'from.x');
    if (!fromX.ok) return fromX;
    const fromY = requireFinite(body.from.y, 'from.y');
    if (!fromY.ok) return fromY;
    const toX = requireFinite(body.to.x, 'to.x');
    if (!toX.ok) return toX;
    const toY = requireFinite(body.to.y, 'to.y');
    if (!toY.ok) return toY;
    return {
      ok: true,
      event: {
        type: 'swipe',
        from: { x: fromX.value, y: fromY.value },
        to: { x: toX.value, y: toY.value },
        ...(body.durationMs !== undefined ? { durationMs: body.durationMs } : {}),
      },
    };
  },
  encode: (event) => ({
    type: event.type,
    from: { x: event.from.x, y: event.from.y },
    to: { x: event.to.x, y: event.to.y },
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
  }),
  apply: async (event, context: AndroidInputContext) => {
    const steps = Math.max(
      2,
      Math.min(
        90,
        Math.round(
          Math.min(
            ANDROID_INPUT_TIMING.maxDurationMs,
            Math.max(ANDROID_INPUT_TIMING.stepMs * 2, event.durationMs ?? 250),
          ) / ANDROID_INPUT_TIMING.stepMs,
        ),
      ),
    );
    context.sendTouch('down', event.from.x, event.from.y);
    for (let step = 1; step <= steps; step += 1) {
      await context.sleep(ANDROID_INPUT_TIMING.stepMs);
      const progress = step / steps;
      context.sendTouch(
        step === steps ? 'up' : 'move',
        event.from.x + (event.to.x - event.from.x) * progress,
        event.from.y + (event.to.y - event.from.y) * progress,
      );
    }
  },
});

const scrollSpec = defineInputSpec({
  type: 'scroll',
  schema: (v) =>
    v.object({
      type: v.literal('scroll'),
      x: v.optional(v.number()),
      y: v.optional(v.number()),
      deltaX: v.optional(v.number()),
      deltaY: v.optional(v.number()),
    }),
  parse: (parsed): InputParseResult<AndroidScrollInput> => {
    if (!parsed.success) return inputParseFailure(parsed.issues);
    const body = parsed.output;
    const x = requireFinite(body.x, 'x');
    if (!x.ok) return x;
    const y = requireFinite(body.y, 'y');
    if (!y.ok) return y;
    const deltaX = requireFinite(body.deltaX, 'deltaX');
    if (!deltaX.ok) return deltaX;
    const deltaY = requireFinite(body.deltaY, 'deltaY');
    if (!deltaY.ok) return deltaY;
    return {
      ok: true,
      event: {
        type: 'scroll',
        x: x.value,
        y: y.value,
        deltaX: deltaX.value,
        deltaY: deltaY.value,
      },
    };
  },
  encode: (event) => ({
    type: event.type,
    x: event.x,
    y: event.y,
    deltaX: event.deltaX,
    deltaY: event.deltaY,
  }),
  apply: (event, context: AndroidInputContext) => {
    context.sendScroll(event.x, event.y, event.deltaX, event.deltaY);
  },
});

const keySpec = defineInputSpec({
  type: 'key',
  schema: (v) =>
    v.object({
      type: v.literal('key'),
      action: v.optional(v.string()),
      key: v.optional(v.string()),
      keycode: v.optional(v.number()),
      text: v.optional(v.string()),
      control: v.optional(v.boolean()),
      alt: v.optional(v.boolean()),
      meta: v.optional(v.boolean()),
      shift: v.optional(v.boolean()),
      repeat: v.optional(v.number()),
    }),
  parse: (parsed): InputParseResult<AndroidKeyInput> => {
    if (!parsed.success) return inputParseFailure(parsed.issues);
    const body = parsed.output;
    if (body.action !== 'down' && body.action !== 'up') {
      return fail("key requires action 'down' or 'up'.");
    }
    if (body.key === undefined && body.keycode === undefined && body.text === undefined) {
      return fail("key requires 'key', 'keycode', or 'text'.");
    }
    return {
      ok: true,
      event: {
        type: 'key',
        action: body.action,
        ...(body.key !== undefined ? { key: body.key } : {}),
        ...(body.keycode !== undefined ? { keycode: body.keycode } : {}),
        ...(body.text !== undefined ? { text: body.text } : {}),
        ...(body.control === true ? { control: true } : {}),
        ...(body.alt === true ? { alt: true } : {}),
        ...(body.meta === true ? { meta: true } : {}),
        ...(body.shift === true ? { shift: true } : {}),
        ...(body.repeat !== undefined ? { repeat: body.repeat } : {}),
      },
    };
  },
  encode: (event) => ({ type: event.type, action: event.action, ...encodeKeyFlags(event) }),
  apply: (event, context: AndroidInputContext) => {
    const metastate = context.metastate(event);
    if (event.text !== undefined && event.text !== '' && event.action === 'down') {
      context.sendText(event.text);
      return;
    }
    if (event.keycode !== undefined) {
      context.sendKeycode(event.action, event.keycode, event.repeat ?? 0, metastate);
      return;
    }
    const key = event.key ?? '';
    const mapped = context.keycodeForName(key);
    if (mapped !== undefined) {
      context.sendKeycode(event.action, mapped, event.repeat ?? 0, metastate);
      return;
    }
    if (event.action === 'down' && key.length === 1) {
      context.sendText(key);
      return;
    }
    throw new Error(`Unsupported Android key '${key}'.`);
  },
});

const navSpec = defineInputSpec({
  type: 'nav',
  schema: (v) =>
    v.object({
      type: v.literal('nav'),
      action: v.optional(v.string()),
    }),
  parse: (parsed): InputParseResult<AndroidNavInput> => {
    if (!parsed.success) return inputParseFailure(parsed.issues);
    const action = parsed.output.action;
    if (action !== 'back' && action !== 'home' && action !== 'app-switch' && action !== 'power') {
      return fail("nav requires action 'back', 'home', 'app-switch', or 'power'.");
    }
    return { ok: true, event: { type: 'nav', action } };
  },
  encode: (event) => ({ type: event.type, action: event.action }),
  apply: (event, context: AndroidInputContext) => {
    const keycode = context.navigationKeycode(event.action);
    context.sendKeycode('down', keycode, 0, 0);
    context.sendKeycode('up', keycode, 0, 0);
  },
});

/** Declarative Android input variants: route validation, session apply, and client encode all read this map. */
export const INPUT_SPECS = {
  touch: touchSpec,
  tap: tapSpec,
  swipe: swipeSpec,
  scroll: scrollSpec,
  key: keySpec,
  nav: navSpec,
} as const;

const inputRegistry = createInputRegistry(INPUT_SPECS);

export const ANDROID_INPUT_TYPES = inputRegistry.types;

export function androidInputEnvelopeSchema(v: InputValibot) {
  return v.looseObject({
    type: v.picklist(ANDROID_INPUT_TYPES),
    serial: v.optional(v.string()),
  });
}

export function parseAndroidInput(v: InputValibot, raw: unknown): InputParseResult<AndroidInputEvent> {
  return inputRegistry.parse(v, raw);
}

export function encodeAndroidInput(event: AndroidInputEvent): Record<string, unknown> {
  return inputRegistry.encode(event);
}

export function applyAndroidInput(event: AndroidInputEvent, context: AndroidInputContext): Promise<void> {
  return inputRegistry.apply(event, context);
}
