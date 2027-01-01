import {
  createInputRegistry,
  defineInputSpec,
  type InputParseResult,
  type InputValibot,
  inputParseFailure,
} from '@dirijen/plugin-annotation/server';

export interface BrowserInputContext {
  readonly dispatchPage: (
    method: string,
    params: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  readonly clampX: (x: number) => number;
  readonly clampY: (y: number) => number;
}

export interface BrowserMouseInput {
  readonly type: 'mouse';
  readonly action: 'move' | 'down' | 'up';
  readonly x: number;
  readonly y: number;
  readonly button?: 'left' | 'middle' | 'right';
  readonly clickCount?: number;
}

export interface BrowserWheelInput {
  readonly type: 'wheel';
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
}

export interface BrowserKeyInput {
  readonly type: 'key';
  readonly key: string;
  readonly control?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}

export interface BrowserTextInput {
  readonly type: 'text';
  readonly text: string;
}

export type BrowserInputEvent = BrowserMouseInput | BrowserWheelInput | BrowserKeyInput | BrowserTextInput;

export type BrowserInputType = BrowserInputEvent['type'];

interface KeyChord {
  readonly key: string;
  readonly code?: string;
  readonly windowsVirtualKeyCode?: number;
  readonly text?: string;
}

const NAMED_KEYS: Readonly<Record<string, KeyChord>> = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 },
};

function keyChordFor(key: string): KeyChord {
  const named = NAMED_KEYS[key];
  if (named !== undefined) return named;
  if (/^F(\d{1,2})$/.test(key)) {
    const num = Number(key.slice(1));
    if (num >= 1 && num <= 12) return { key, code: key, windowsVirtualKeyCode: 111 + num };
  }
  if (key.length === 1) {
    const isLetter = /[a-zA-Z]/.test(key);
    const isDigit = /[0-9]/.test(key);
    return {
      key,
      text: key,
      ...(isLetter
        ? { code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) }
        : isDigit
          ? { code: `Digit${key}`, windowsVirtualKeyCode: key.charCodeAt(0) }
          : {}),
    };
  }
  return { key };
}

function modifierBitmask(event: {
  readonly control?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}): number {
  return (
    (event.alt === true ? 1 : 0) |
    (event.control === true ? 2 : 0) |
    (event.meta === true ? 4 : 0) |
    (event.shift === true ? 8 : 0)
  );
}

const mouseSpec = defineInputSpec({
  type: 'mouse',
  schema: (v) =>
    v.object({
      type: v.literal('mouse'),
      action: v.optional(v.picklist(['move', 'down', 'up'])),
      x: v.optional(v.number()),
      y: v.optional(v.number()),
      button: v.optional(v.picklist(['left', 'middle', 'right'])),
      clickCount: v.optional(v.number()),
    }),
  parse: (parsed): InputParseResult<BrowserMouseInput> => {
    if (!parsed.success) return inputParseFailure(parsed.issues);
    const body = parsed.output;
    return {
      ok: true,
      event: {
        type: 'mouse',
        action: body.action ?? 'move',
        x: body.x ?? 0,
        y: body.y ?? 0,
        ...(body.button !== undefined ? { button: body.button } : {}),
        ...(body.clickCount !== undefined ? { clickCount: body.clickCount } : {}),
      },
    };
  },
  encode: (event) => ({
    type: event.type,
    action: event.action,
    x: event.x,
    y: event.y,
    ...(event.button !== undefined ? { button: event.button } : {}),
    ...(event.clickCount !== undefined ? { clickCount: event.clickCount } : {}),
  }),
  apply: (event, context: BrowserInputContext) =>
    context
      .dispatchPage('Input.dispatchMouseEvent', {
        type:
          event.action === 'move' ? 'mouseMoved' : event.action === 'down' ? 'mousePressed' : 'mouseReleased',
        x: context.clampX(event.x),
        y: context.clampY(event.y),
        button: event.button ?? 'left',
        clickCount: event.clickCount ?? 1,
      })
      .then(() => undefined),
});

const wheelSpec = defineInputSpec({
  type: 'wheel',
  schema: (v) =>
    v.object({
      type: v.literal('wheel'),
      x: v.optional(v.number()),
      y: v.optional(v.number()),
      deltaX: v.optional(v.number()),
      deltaY: v.optional(v.number()),
    }),
  parse: (parsed): InputParseResult<BrowserWheelInput> => {
    if (!parsed.success) return inputParseFailure(parsed.issues);
    const body = parsed.output;
    return {
      ok: true,
      event: {
        type: 'wheel',
        x: body.x ?? 0,
        y: body.y ?? 0,
        deltaX: body.deltaX ?? 0,
        deltaY: body.deltaY ?? 0,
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
  apply: (event, context: BrowserInputContext) =>
    context
      .dispatchPage('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: context.clampX(event.x),
        y: context.clampY(event.y),
        deltaX: event.deltaX,
        deltaY: event.deltaY,
      })
      .then(() => undefined),
});

const keySpec = defineInputSpec({
  type: 'key',
  schema: (v) =>
    v.object({
      type: v.literal('key'),
      key: v.optional(v.string()),
      control: v.optional(v.boolean()),
      alt: v.optional(v.boolean()),
      meta: v.optional(v.boolean()),
      shift: v.optional(v.boolean()),
    }),
  parse: (parsed): InputParseResult<BrowserKeyInput> => {
    if (!parsed.success) return inputParseFailure(parsed.issues);
    const body = parsed.output;
    if (body.key === undefined || body.key === '') {
      return { ok: false, error: 'key input requires a key' };
    }
    return {
      ok: true,
      event: {
        type: 'key',
        key: body.key,
        ...(body.control === true ? { control: true } : {}),
        ...(body.alt === true ? { alt: true } : {}),
        ...(body.meta === true ? { meta: true } : {}),
        ...(body.shift === true ? { shift: true } : {}),
      },
    };
  },
  encode: (event) => ({
    type: event.type,
    key: event.key,
    ...(event.control === true ? { control: true } : {}),
    ...(event.alt === true ? { alt: true } : {}),
    ...(event.meta === true ? { meta: true } : {}),
    ...(event.shift === true ? { shift: true } : {}),
  }),
  apply: async (event, context: BrowserInputContext) => {
    const chord = keyChordFor(event.key);
    const modifiers = modifierBitmask(event);
    const base = {
      key: chord.key,
      ...(chord.code !== undefined ? { code: chord.code } : {}),
      ...(chord.windowsVirtualKeyCode !== undefined
        ? { windowsVirtualKeyCode: chord.windowsVirtualKeyCode }
        : {}),
      ...(modifiers !== 0 ? { modifiers } : {}),
    };
    // One keyDown carrying `text` (for printable keys) plus keyUp —
    // sending an additional `char` event would insert the character twice.
    await context.dispatchPage('Input.dispatchKeyEvent', {
      type: 'keyDown',
      ...base,
      ...(chord.text !== undefined ? { text: chord.text, unmodifiedText: chord.text } : {}),
    });
    await context.dispatchPage('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  },
});

const textSpec = defineInputSpec({
  type: 'text',
  schema: (v) =>
    v.object({
      type: v.literal('text'),
      text: v.optional(v.string()),
    }),
  parse: (parsed): InputParseResult<BrowserTextInput> => {
    if (!parsed.success) return inputParseFailure(parsed.issues);
    return { ok: true, event: { type: 'text', text: parsed.output.text ?? '' } };
  },
  encode: (event) => ({ type: event.type, text: event.text }),
  apply: async (event, context: BrowserInputContext) => {
    if (event.text !== '') await context.dispatchPage('Input.insertText', { text: event.text });
  },
});

/** Declarative browser input variants: route validation, session apply, and client encode all read this map. */
export const INPUT_SPECS = {
  mouse: mouseSpec,
  wheel: wheelSpec,
  key: keySpec,
  text: textSpec,
} as const;

const inputRegistry = createInputRegistry(INPUT_SPECS);

export const BROWSER_INPUT_TYPES = inputRegistry.types;

export function browserInputEnvelopeSchema(v: InputValibot) {
  return v.looseObject({ type: v.picklist(BROWSER_INPUT_TYPES) });
}

export function parseBrowserInput(v: InputValibot, raw: unknown): InputParseResult<BrowserInputEvent> {
  return inputRegistry.parse(v, raw);
}

export function encodeBrowserInput(event: BrowserInputEvent): Record<string, unknown> {
  return inputRegistry.encode(event);
}

export function applyBrowserInput(event: BrowserInputEvent, context: BrowserInputContext): Promise<void> {
  return inputRegistry.apply(event, context);
}
