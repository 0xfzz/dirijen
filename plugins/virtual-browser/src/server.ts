import { registerAnnotationPromptReferenceKind } from '@dirijen/plugin-annotation/server';
import {
  createPluginApp,
  guardPluginRoute,
  HttpError,
  mountPluginRoutes,
  type PluginHostPorts,
  type PluginServerContext,
  parseJsonBody,
  parseOptionalIntQuery,
  v,
} from '@dirijen/web-sdk/server';
import { VirtualBrowserSession } from './browser-session.ts';
import { browserInputEnvelopeSchema, parseBrowserInput } from './input-specs.ts';
import {
  BROWSER_SERVER_TIMING,
  normalizeSettings,
  PLUGIN_ID,
  type VirtualBrowserSettings,
  validateNavigationUrl,
} from './shared.ts';

/** One session per activation context; disposed in `onStop(ctx)`. */
const sessions = new WeakMap<PluginServerContext, VirtualBrowserSession>();
const promptKindRegistrations = new WeakMap<PluginServerContext, () => void>();

function hostPortsFor(ctx: PluginServerContext): PluginHostPorts {
  if (ctx.host === undefined) {
    throw new HttpError(500, 'INTERNAL', 'virtual-browser requires capability-gated host ports');
  }
  return ctx.host;
}

const openBody = v.object({
  url: v.optional(v.string()),
  viewportWidth: v.optional(v.number()),
  viewportHeight: v.optional(v.number()),
});
const navigateBody = v.object({ url: v.string() });
const viewportBody = v.object({ width: v.number(), height: v.number() });
const inputEnvelopeSchema = browserInputEnvelopeSchema(v);

function settingsOf(ctx: PluginServerContext): Required<VirtualBrowserSettings> {
  return normalizeSettings(ctx.scopedDb.settings());
}

export function onLoad(ctx: PluginServerContext) {
  promptKindRegistrations.get(ctx)?.();
  promptKindRegistrations.set(ctx, registerAnnotationPromptReferenceKind(ctx.promptReferences));
}

export async function onStart(ctx: PluginServerContext) {
  const previous = sessions.get(ctx);
  if (previous !== undefined) await previous.stop().catch(() => undefined);
  const session = new VirtualBrowserSession(
    hostPortsFor(ctx),
    ctx.log === undefined ? undefined : (message) => ctx.log?.info(message),
  );
  sessions.set(ctx, session);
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
    const body = await parseJsonBody(c, inputEnvelopeSchema);
    const parsed = parseBrowserInput(v, body);
    if (!parsed.ok) throw new HttpError(400, 'INVALID_BODY', parsed.error);
    if (session.getStatus().state !== 'running') {
      throw new HttpError(409, 'CONFLICT', 'Virtual browser is not running.');
    }
    await guardPluginRoute(async () => {
      await session.applyInput(parsed.event);
    });
    return c.json({ ok: true });
  });

  app.get('/frame', async (c) => {
    const after = parseOptionalIntQuery(c.req.query('after'), 'after') ?? 0;
    const timeoutRaw =
      parseOptionalIntQuery(c.req.query('timeout'), 'timeout') ?? BROWSER_SERVER_TIMING.frameDefaultTimeoutMs;
    const timeout = Math.min(BROWSER_SERVER_TIMING.frameMaxTimeoutMs, Math.max(0, timeoutRaw));
    const frame = await session.waitForFrame(after, timeout, c.req.raw.signal);
    return c.json(frame);
  });

  mountPluginRoutes(ctx, PLUGIN_ID, app, { label: 'virtual browser' });
}

export async function onStop(ctx?: PluginServerContext) {
  if (ctx === undefined) return;
  promptKindRegistrations.get(ctx)?.();
  promptKindRegistrations.delete(ctx);
  const session = sessions.get(ctx);
  sessions.delete(ctx);
  await session?.stop();
}

export default { onLoad, onStart, onStop };
