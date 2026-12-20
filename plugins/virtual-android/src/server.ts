import { annotationPromptReferenceKind } from '@dirijen/plugin-annotation';
import { errorMessage } from '@dirijen/web-sdk';
import {
  createPluginApp,
  guardPluginRoute,
  HttpError,
  mountPluginRoutes,
  type PluginServerContext,
  parseJsonBody,
  v,
} from '@dirijen/web-sdk/server';
import { listAndroidDevices, validateSelectedDevice } from './adb.ts';
import { VirtualAndroidSession } from './android-session.ts';
import { type AndroidInputEvent, type AndroidNavAction, normalizeSettings, PLUGIN_ID } from './shared.ts';

const session = new VirtualAndroidSession();

const startBody = v.object({ serial: v.string() });
const pointSchema = v.object({ x: v.number(), y: v.number() });
const inputBody = v.object({
  type: v.picklist(['touch', 'tap', 'swipe', 'scroll', 'key', 'nav']),
  serial: v.optional(v.string()),
  action: v.optional(v.string()),
  x: v.optional(v.number()),
  y: v.optional(v.number()),
  pointerId: v.optional(v.number()),
  from: v.optional(pointSchema),
  to: v.optional(pointSchema),
  durationMs: v.optional(v.number()),
  deltaX: v.optional(v.number()),
  deltaY: v.optional(v.number()),
  key: v.optional(v.string()),
  keycode: v.optional(v.number()),
  text: v.optional(v.string()),
  control: v.optional(v.boolean()),
  alt: v.optional(v.boolean()),
  meta: v.optional(v.boolean()),
  shift: v.optional(v.boolean()),
  repeat: v.optional(v.number()),
});

function settingsOf(ctx: PluginServerContext) {
  return normalizeSettings(ctx.scopedDb.settings());
}

function requireFinite(value: number | undefined, name: string): number {
  if (value === undefined || !Number.isFinite(value)) {
    throw new HttpError(400, 'INVALID_BODY', `'${name}' is required.`);
  }
  return value;
}

function toInputEvent(body: v.InferOutput<typeof inputBody>): AndroidInputEvent {
  switch (body.type) {
    case 'touch': {
      const action = body.action;
      if (action !== 'down' && action !== 'move' && action !== 'up') {
        throw new HttpError(400, 'INVALID_BODY', "touch requires action 'down', 'move', or 'up'.");
      }
      return {
        type: 'touch',
        action,
        x: requireFinite(body.x, 'x'),
        y: requireFinite(body.y, 'y'),
        ...(body.pointerId !== undefined ? { pointerId: body.pointerId } : {}),
      };
    }
    case 'tap':
      return {
        type: 'tap',
        x: requireFinite(body.x, 'x'),
        y: requireFinite(body.y, 'y'),
      };
    case 'swipe': {
      if (body.from === undefined || body.to === undefined) {
        throw new HttpError(400, 'INVALID_BODY', "swipe requires 'from' and 'to' points.");
      }
      return {
        type: 'swipe',
        from: { x: requireFinite(body.from.x, 'from.x'), y: requireFinite(body.from.y, 'from.y') },
        to: { x: requireFinite(body.to.x, 'to.x'), y: requireFinite(body.to.y, 'to.y') },
        ...(body.durationMs !== undefined ? { durationMs: body.durationMs } : {}),
      };
    }
    case 'scroll':
      return {
        type: 'scroll',
        x: requireFinite(body.x, 'x'),
        y: requireFinite(body.y, 'y'),
        deltaX: requireFinite(body.deltaX, 'deltaX'),
        deltaY: requireFinite(body.deltaY, 'deltaY'),
      };
    case 'key': {
      if (body.action !== 'down' && body.action !== 'up') {
        throw new HttpError(400, 'INVALID_BODY', "key requires action 'down' or 'up'.");
      }
      if (body.key === undefined && body.keycode === undefined && body.text === undefined) {
        throw new HttpError(400, 'INVALID_BODY', "key requires 'key', 'keycode', or 'text'.");
      }
      return {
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
      };
    }
    case 'nav': {
      const action = body.action;
      if (action !== 'back' && action !== 'home' && action !== 'app-switch' && action !== 'power') {
        throw new HttpError(
          400,
          'INVALID_BODY',
          "nav requires action 'back', 'home', 'app-switch', or 'power'.",
        );
      }
      return { type: 'nav', action: action as AndroidNavAction };
    }
  }
}

export function onLoad(ctx: PluginServerContext) {
  ctx.promptReferences.register(annotationPromptReferenceKind);
}

export function onStart(ctx: PluginServerContext) {
  const app = createPluginApp({
    onError: (error) => ctx.log?.error('virtual android route failed', { error }),
  });

  app.get('/devices', async (c) => c.json(await listAndroidDevices(settingsOf(ctx))));
  app.get('/status', (c) => c.json(session.getStatus()));

  app.post('/start', async (c) => {
    const body = await parseJsonBody(c, startBody);
    const settings = settingsOf(ctx);
    const validated = await validateSelectedDevice(settings, body.serial).catch((error: unknown) => {
      throw new HttpError(409, 'CONFLICT', errorMessage(error));
    });
    const status = await guardPluginRoute(() =>
      session.start(settings, validated.device, validated.adbPath, validated.scrcpyServerPath),
    );
    return c.json(status);
  });

  app.post('/stop', async (c) => c.json(await session.stop()));

  app.get('/stream', (c) => {
    const serial = c.req.query('serial')?.trim() ?? '';
    const status = session.getStatus();
    if (status.state !== 'running' || status.serial === null) {
      throw new HttpError(409, 'CONFLICT', 'Virtual Android is not running. Start a device first.');
    }
    if (serial === '' || serial !== status.serial) {
      throw new HttpError(
        409,
        'CONFLICT',
        `Active Android device is '${status.serial}', not '${serial || '(missing)'}'.`,
      );
    }
    const stream = session.openStream(serial, c.req.raw.signal);
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  app.post('/input', async (c) => {
    const body = await parseJsonBody(c, inputBody);
    const event = toInputEvent(body);
    const status = session.getStatus();
    if (status.state !== 'running' || status.serial === null) {
      throw new HttpError(409, 'CONFLICT', 'Virtual Android is not running.');
    }
    if (body.serial !== undefined && body.serial.trim() !== '' && body.serial !== status.serial) {
      throw new HttpError(409, 'CONFLICT', `Active Android device is '${status.serial}'.`);
    }
    await guardPluginRoute(() => session.applyInput(event));
    return c.json({ ok: true });
  });

  app.post('/screenshot', async (c) => {
    if (session.getStatus().state !== 'running') {
      throw new HttpError(409, 'CONFLICT', 'Virtual Android is not running. Start a device first.');
    }
    return c.json(await guardPluginRoute(() => session.captureScreenshot()));
  });

  mountPluginRoutes(ctx, PLUGIN_ID, app, { label: 'virtual android' });
}

export async function onStop() {
  await session.stop();
}

export default { onLoad, onStart, onStop };
