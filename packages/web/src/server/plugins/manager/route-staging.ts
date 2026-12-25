/**
 * Staged plugin route and middleware mounting.
 *
 * Plugin sub-apps are wrapped with an unmatched sentinel so a miss in an
 * earlier stage falls through to later stages or host routes. Staged middleware
 * must never intercept protected control-plane paths.
 */

import { isProtectedApiPath, PLUGIN_API_PREFIX, pluginApiBase } from '@dirijen/web-sdk/server';
import { type Context, Hono } from 'hono';
import type { PluginMiddlewareStage, PluginRouteMountStage } from './contracts.ts';

export function normalizePrefix(path: string): string {
  const trimmed = path.trim();
  if (trimmed === '' || trimmed === '/') return '/';
  return `/${trimmed.replace(/^\/+|\/+$/g, '')}`;
}

export function isOwnPluginPath(path: string, pluginId: string): boolean {
  const ownPrefix = pluginApiBase(pluginId);
  return path === ownPrefix || path.startsWith(`${ownPrefix}/`);
}

export function matchesPrefix(prefix: string, reqPath: string): boolean {
  if (prefix === '/') return true;
  return reqPath === prefix || reqPath.startsWith(`${prefix}/`);
}

const UNMATCHED_STAGE_HEADER = 'x-dirijen-plugin-unmatched';

function wrapPluginSubApp(subApp: Hono): Hono {
  const wrapper = new Hono();
  wrapper.route('/', subApp);
  wrapper.notFound((_c) => new Response(null, { status: 404, headers: { [UNMATCHED_STAGE_HEADER]: '1' } }));
  return wrapper;
}

async function dispatchHonoStages(
  stages: readonly PluginRouteMountStage[],
  c: Context,
  orderRank: ReadonlyMap<string, number>,
): Promise<Response | undefined> {
  const sorted = [...stages].sort(
    (a, b) => (orderRank.get(a.pluginId) ?? 0) - (orderRank.get(b.pluginId) ?? 0),
  );
  const reqPath = c.req.path;
  for (const stage of sorted) {
    if (!matchesPrefix(stage.path, reqPath)) continue;
    const subPath = stage.path === '/' ? reqPath : reqPath.slice(stage.path.length) || '/';
    const url = new URL(c.req.url);
    url.pathname = subPath;
    const subReq = new Request(url.toString(), c.req.raw);
    const res = await stage.app.fetch(subReq, c.env);
    if (res.headers.get(UNMATCHED_STAGE_HEADER) === '1') continue;
    return res;
  }
  return undefined;
}

/** Mount active `wire:override` plugin sub-apps ahead of host routes. */
export function mountOverrideRoutes(
  app: Hono,
  stagedRoutes: readonly PluginRouteMountStage[],
  orderRankMap: () => ReadonlyMap<string, number>,
): void {
  app.use('/api/*', async (c, next) => {
    if (stagedRoutes.length === 0 || isProtectedApiPath(c.req.path)) {
      await next();
      return;
    }
    const overrides = stagedRoutes.filter((stage) => stage.override);
    if (overrides.length > 0) {
      const res = await dispatchHonoStages(overrides, c, orderRankMap());
      if (res !== undefined) return res;
    }
    await next();
    return undefined;
  });
}

/** Mount active non-override plugin sub-apps behind control-plane routes. */
export function mountRoutes(
  app: Hono,
  stagedRoutes: readonly PluginRouteMountStage[],
  orderRankMap: () => ReadonlyMap<string, number>,
): void {
  app.use(`${PLUGIN_API_PREFIX}/*`, async (c, next) => {
    if (stagedRoutes.length > 0) {
      const ownStages = stagedRoutes.filter((stage) => !stage.override);
      if (ownStages.length > 0) {
        const res = await dispatchHonoStages(ownStages, c, orderRankMap());
        if (res !== undefined) return res;
      }
    }
    await next();
    return undefined;
  });
}

/** Mount staged plugin middleware before host routes. */
export function mountPluginMiddleware(
  app: Hono,
  stagedMiddleware: readonly PluginMiddlewareStage[],
  orderRankMap: () => ReadonlyMap<string, number>,
): void {
  app.use('*', async (c, next) => {
    if (stagedMiddleware.length === 0) {
      await next();
      return;
    }
    const rank = orderRankMap();
    const matching = [...stagedMiddleware]
      .filter(
        (stage) =>
          matchesPrefix(stage.path, c.req.path) &&
          // Catch-all prefixes must never intercept the auth/plugin control plane.
          !isProtectedApiPath(c.req.path, isOwnPluginPath(stage.path, stage.pluginId) ? stage.pluginId : ''),
      )
      .sort((a, b) => (rank.get(a.pluginId) ?? 0) - (rank.get(b.pluginId) ?? 0));
    if (matching.length === 0) {
      await next();
      return;
    }
    let idx = 0;
    // A middleware may short-circuit by returning a Response (Hono contract).
    const run = async (): Promise<Response | undefined> => {
      const stage = matching[idx++];
      if (!stage) {
        await next();
        return undefined;
      }
      const forward = async (): Promise<void> => {
        const downstream = await run();
        if (downstream !== undefined) c.res = downstream;
      };
      return (await stage.middleware(c, forward)) ?? undefined;
    };
    return await run();
  });
}

/** Wrap a plugin sub-app with the unmatched-stage sentinel. */
export function createPluginRouteStage(
  pluginId: string,
  path: string,
  override: boolean,
  subApp: Hono,
): PluginRouteMountStage {
  return {
    pluginId,
    path,
    override,
    app: wrapPluginSubApp(subApp),
  };
}
