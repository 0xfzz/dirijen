import {
  HttpError,
  type PluginServerContext,
  parseJsonBody,
  parseOptionalIntQuery,
  v,
} from '@dirijen/web-sdk/server';
import { Hono } from 'hono';
import { VirtualBrowserSession } from './browser-session.ts';
import {
  type BrowserInputEvent,
  normalizeSettings,
  type VirtualBrowserSettings,
  validateNavigationUrl,
} from './shared.ts';

const session = new VirtualBrowserSession();

const openBody = v.object({
  url: v.optional(v.string()),
  viewportWidth: v.optional(v.number()),
  viewportHeight: v.optional(v.number()),
});
const navigateBody = v.object({ url: v.string() });
const viewportBody = v.object({ width: v.number(), height: v.number() });
const inputBody = v.object({
  type: v.picklist(['mouse', 'wheel', 'key', 'text']),
  action: v.optional(v.picklist(['move', 'down', 'up'])),
  x: v.optional(v.number()),
  y: v.optional(v.number()),
  deltaX: v.optional(v.number()),
  deltaY: v.optional(v.number()),
  button: v.optional(v.picklist(['left', 'middle', 'right'])),
  clickCount: v.optional(v.number()),
  key: v.optional(v.string()),
  text: v.optional(v.string()),
  control: v.optional(v.boolean()),
  alt: v.optional(v.boolean()),
  meta: v.optional(v.boolean()),
  shift: v.optional(v.boolean()),
});

function settingsOf(ctx: PluginServerContext): Required<VirtualBrowserSettings> {
  return normalizeSettings(ctx.scopedDb.settings<VirtualBrowserSettings>());
}

function toInputEvent(body: v.InferOutput<typeof inputBody>): BrowserInputEvent {
  switch (body.type) {
    case 'mouse':
      return {
        type: 'mouse',
        action: body.action ?? 'move',
        x: body.x ?? 0,
        y: body.y ?? 0,
        ...(body.button !== undefined ? { button: body.button } : {}),
        ...(body.clickCount !== undefined ? { clickCount: body.clickCount } : {}),
      };
    case 'wheel':
      return {
        type: 'wheel',
        x: body.x ?? 0,
        y: body.y ?? 0,
        deltaX: body.deltaX ?? 0,
        deltaY: body.deltaY ?? 0,
      };
    case 'key':
      if (body.key === undefined || body.key === '')
        throw new HttpError(400, 'INVALID_BODY', 'key input requires a key');
      return {
        type: 'key',
        key: body.key,
        ...(body.control === true ? { control: true } : {}),
        ...(body.alt === true ? { alt: true } : {}),
        ...(body.meta === true ? { meta: true } : {}),
        ...(body.shift === true ? { shift: true } : {}),
      };
    case 'text':
      return { type: 'text', text: body.text ?? '' };
  }
}

async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'ADAPTER_FAILED', error instanceof Error ? error.message : String(error));
  }
}

export function onStart(ctx: PluginServerContext) {
  const app = new Hono();
  // Plugin sub-apps are dispatched through their own fetch(), so thrown
  // errors never reach the host wire's onError shaping. Shape HttpErrors
  // (ours and parseJsonBody's) here or Hono's default would flatten to 500.
  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(
        { code: err.code, message: err.message, detail: err.message },
        err.status as 400 | 401 | 403 | 404 | 409 | 500 | 502,
      );
    }
    return c.json({ code: 'INTERNAL', message: 'Internal error', detail: 'Internal error' }, 500);
  });

  app.get('/status', (c) => c.json(session.getStatus()));

  app.post('/open', async (c) => {
    const body = await parseJsonBody(c, openBody, { optional: true });
    const settings = settingsOf(ctx);
    const requested = body.url?.trim() ?? '';
    const targetInput = requested !== '' ? requested : settings.defaultUrl;
    const validated = validateNavigationUrl(targetInput);
    if (!validated.ok) throw new HttpError(400, 'INVALID_BODY', validated.reason);
    const status = await guard(() =>
      session.open({
        executablePath: settings.executablePath,
        url: validated.url,
        viewportWidth: body.viewportWidth ?? settings.viewportWidth,
        viewportHeight: body.viewportHeight ?? settings.viewportHeight,
        idleMinutes: settings.idleMinutes,
      }),
    );
    return c.json(status);
  });

  app.post('/navigate', async (c) => {
    const body = await parseJsonBody(c, navigateBody);
    const validated = validateNavigationUrl(body.url);
    if (!validated.ok) throw new HttpError(400, 'INVALID_BODY', validated.reason);
    if (session.getStatus().state !== 'running') {
      throw new HttpError(409, 'CONFLICT', 'Virtual browser is not running. Open it first.');
    }
    return c.json(await guard(() => session.navigate(validated.url)));
  });

  const ensureRunning = (): void => {
    if (session.getStatus().state !== 'running') {
      throw new HttpError(409, 'CONFLICT', 'Virtual browser is not running.');
    }
  };

  app.post('/reload', (c) => {
    ensureRunning();
    return guard(async () => c.json(await session.reload()));
  });
  app.post('/back', (c) => {
    ensureRunning();
    return guard(async () => c.json(await session.back()));
  });
  app.post('/forward', (c) => {
    ensureRunning();
    return guard(async () => c.json(await session.forward()));
  });
  app.post('/stop', async (c) => c.json(await session.stop()));

  app.post('/viewport', async (c) => {
    const body = await parseJsonBody(c, viewportBody);
    return c.json(await session.setViewport(body.width, body.height));
  });

  app.post('/input', async (c) => {
    const body = await parseJsonBody(c, inputBody);
    const event = toInputEvent(body);
    if (session.getStatus().state !== 'running') {
      throw new HttpError(409, 'CONFLICT', 'Virtual browser is not running.');
    }
    await guard(async () => {
      await session.applyInput(event);
    });
    return c.json({ ok: true });
  });

  app.get('/frame', async (c) => {
    const after = parseOptionalIntQuery(c.req.query('after'), 'after') ?? 0;
    const timeoutRaw = parseOptionalIntQuery(c.req.query('timeout'), 'timeout') ?? 12_000;
    const timeout = Math.min(25_000, Math.max(0, timeoutRaw));
    const frame = await session.waitForFrame(after, timeout, c.req.raw.signal);
    return c.json(frame);
  });

  ctx.routes?.mount(`/api/plugins/${'virtual-browser'}`, app);
  ctx.log?.info('virtual browser routes mounted at /api/plugins/virtual-browser');
}

export async function onStop() {
  await session.stop();
}

export default { onStart, onStop };
