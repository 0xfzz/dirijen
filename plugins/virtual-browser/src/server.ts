import { annotationPromptReferenceKind } from '@dirijen/plugin-annotation';
import {
  createPluginApp,
  guardPluginRoute,
  HttpError,
  mountPluginRoutes,
  type PluginServerContext,
  parseJsonBody,
  parseOptionalIntQuery,
  v,
} from '@dirijen/web-sdk/server';
import { VirtualBrowserSession } from './browser-session.ts';
import {
  type BrowserInputEvent,
  normalizeSettings,
  PLUGIN_ID,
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

export function onLoad(ctx: PluginServerContext) {
  ctx.promptReferences.register(annotationPromptReferenceKind);
}

export function onStart(ctx: PluginServerContext) {
  const app = createPluginApp({
    onError: (error) => ctx.log?.error('virtual browser route failed', { error }),
  });

  app.get('/status', (c) => c.json(session.getStatus()));

  app.post('/open', async (c) => {
    const body = await parseJsonBody(c, openBody, { optional: true });
    const settings = settingsOf(ctx);
    const requested = body.url?.trim() ?? '';
    const targetInput = requested !== '' ? requested : settings.defaultUrl;
    const validated = validateNavigationUrl(targetInput);
    if (!validated.ok) throw new HttpError(400, 'INVALID_BODY', validated.reason);
    const status = await guardPluginRoute(() =>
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
    return c.json(await guardPluginRoute(() => session.navigate(validated.url)));
  });

  const ensureRunning = (): void => {
    if (session.getStatus().state !== 'running') {
      throw new HttpError(409, 'CONFLICT', 'Virtual browser is not running.');
    }
  };

  app.post('/reload', async (c) => {
    ensureRunning();
    return c.json(await guardPluginRoute(() => session.reload()));
  });
  app.post('/back', async (c) => {
    ensureRunning();
    return c.json(await guardPluginRoute(() => session.back()));
  });
  app.post('/forward', async (c) => {
    ensureRunning();
    return c.json(await guardPluginRoute(() => session.forward()));
  });
  app.post('/stop', async (c) => c.json(await session.stop()));

  app.post('/screenshot', async (c) => {
    ensureRunning();
    return guardPluginRoute(async () => c.json(await session.captureScreenshot()));
  });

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
    await guardPluginRoute(async () => {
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

  mountPluginRoutes(ctx, PLUGIN_ID, app, { label: 'virtual browser' });
}

export async function onStop() {
  await session.stop();
}

export default { onLoad, onStart, onStop };
