import { registerAnnotationPromptReferenceKind } from '@dirijen/plugin-annotation/server';
import { errorMessage } from '@dirijen/web-sdk';
import {
  createPluginApp,
  guardPluginRoute,
  HttpError,
  mountPluginRoutes,
  type PluginHostPorts,
  type PluginServerContext,
  parseJsonBody,
  v,
} from '@dirijen/web-sdk/server';
import { listAndroidDevices, validateSelectedDevice } from './adb.ts';
import { VirtualAndroidSession } from './android-session.ts';
import { androidInputEnvelopeSchema, parseAndroidInput } from './input-specs.ts';
import { normalizeSettings, PLUGIN_ID } from './shared.ts';

/** One session per activation context; disposed in `onStop(ctx)`. */
const sessions = new WeakMap<PluginServerContext, VirtualAndroidSession>();
const promptKindRegistrations = new WeakMap<PluginServerContext, () => void>();

function hostPortsFor(ctx: PluginServerContext): PluginHostPorts {
  if (ctx.host === undefined) {
    throw new HttpError(500, 'INTERNAL', 'virtual-android requires capability-gated host ports');
  }
  return ctx.host;
}

const startBody = v.object({ serial: v.string() });
const inputEnvelopeSchema = androidInputEnvelopeSchema(v);

function settingsOf(ctx: PluginServerContext) {
  return normalizeSettings(ctx.scopedDb.settings());
}

export function onLoad(ctx: PluginServerContext) {
  promptKindRegistrations.get(ctx)?.();
  promptKindRegistrations.set(ctx, registerAnnotationPromptReferenceKind(ctx.promptReferences));
}

export async function onStart(ctx: PluginServerContext) {
  const host = hostPortsFor(ctx);
  const previous = sessions.get(ctx);
  if (previous !== undefined) await previous.stop().catch(() => undefined);
  const session = new VirtualAndroidSession(host);
  sessions.set(ctx, session);
  const app = createPluginApp({
    onError: (error) => ctx.log?.error('virtual android route failed', { error }),
  });

  app.get('/devices', async (c) => c.json(await listAndroidDevices(host, settingsOf(ctx))));
  app.get('/status', (c) => c.json(session.getStatus()));

  app.post('/start', async (c) => {
    const body = await parseJsonBody(c, startBody);
    const settings = settingsOf(ctx);
    const validated = await validateSelectedDevice(host, settings, body.serial).catch((error: unknown) => {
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
    const body = await parseJsonBody(c, inputEnvelopeSchema);
    const parsed = parseAndroidInput(v, body);
    if (!parsed.ok) throw new HttpError(400, 'INVALID_BODY', parsed.error);
    const status = session.getStatus();
    if (status.state !== 'running' || status.serial === null) {
      throw new HttpError(409, 'CONFLICT', 'Virtual Android is not running.');
    }
    if (body.serial !== undefined && body.serial.trim() !== '' && body.serial !== status.serial) {
      throw new HttpError(409, 'CONFLICT', `Active Android device is '${status.serial}'.`);
    }
    await guardPluginRoute(() => session.applyInput(parsed.event));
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

export async function onStop(ctx?: PluginServerContext) {
  if (ctx === undefined) return;
  promptKindRegistrations.get(ctx)?.();
  promptKindRegistrations.delete(ctx);
  const session = sessions.get(ctx);
  sessions.delete(ctx);
  await session?.stop();
}

export default { onLoad, onStart, onStop };
