import { errorMessage } from '@dirijen/protocol';
import { Hono } from 'hono';
import { pluginApiBase } from '../plugins/plugin-paths.ts';
import { HttpError } from '../shared/http-error.ts';
import type { PluginServerContext } from './context.ts';
import { toWireErrorResponse } from './http.ts';

export interface PluginAppOptions {
  /** Optional hook for logging unexpected route failures. */
  readonly onError?: ((error: unknown) => void) | undefined;
}

/**
 * Create a Hono sub-app with the host wire's error envelope. Plugin sub-apps
 * are dispatched directly, so they must shape their own `HttpError`s and hide
 * unexpected failures instead of leaking raw Node/SQLite errors.
 */
export function createPluginApp(options: PluginAppOptions = {}): Hono {
  const app = new Hono();
  app.onError((error, c) => {
    if (!(error instanceof HttpError)) options.onError?.(error);
    const shaped = toWireErrorResponse(error);
    if (shaped.headers !== undefined) {
      for (const [name, value] of Object.entries(shaped.headers)) c.header(name, value);
    }
    return c.json(shaped.body, shaped.status);
  });
  return app;
}

/** Preserve explicit HTTP failures and normalize unexpected route faults to 502. */
export async function guardPluginRoute<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'PLUGIN_FAILED', errorMessage(error));
  }
}

export interface MountPluginRoutesOptions {
  /** Optional label used in the mount log; defaults to the plugin id. */
  readonly label?: string | undefined;
}

/** Mount a plugin sub-app at its conventional `/api/plugins/<id>` namespace. */
export function mountPluginRoutes(
  ctx: PluginServerContext,
  pluginId: string,
  app: Hono,
  options: MountPluginRoutesOptions = {},
): string {
  const id = pluginId.trim();
  if (id === '') throw new HttpError(400, 'INVALID_BODY', 'plugin id is required to mount routes');
  const path = pluginApiBase(id);
  ctx.routes?.mount(path, app);
  ctx.log?.info(`${options.label ?? id} routes mounted at ${path}`);
  return path;
}
