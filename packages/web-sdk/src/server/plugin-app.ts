import { errorMessage } from '@dirijen/protocol';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { HttpError } from '../shared/http-error.ts';
import type { PluginServerContext } from './context.ts';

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
    if (error instanceof HttpError) {
      return c.json(
        {
          error: {
            code: error.code,
            message: error.message,
            ...(error.hint !== undefined ? { hint: error.hint } : {}),
          },
        },
        error.status as ContentfulStatusCode,
      );
    }
    options.onError?.(error);
    return c.json({ error: { code: 'INTERNAL', message: 'Internal error' } }, 500);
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
  const path = `/api/plugins/${id}`;
  ctx.routes?.mount(path, app);
  ctx.log?.info(`${options.label ?? id} routes mounted at ${path}`);
  return path;
}
