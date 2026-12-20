/**
 * `/api/adapters/*` — capability reads, probing, login, and the HARNESS CONTROL
 * PLANE (install, enable/disable, reload, settings, uninstall, assets).
 *
 * Two halves on one resource because they address the same thing: what harnesses
 * this host has and what each can do. Every mutation goes through
 * `AdapterHarnessManager`, which registers/unregisters with core's dynamic
 * registry — so installing a BYO harness needs no server restart — and through
 * `ServerHookPipeline`, so a plugin can veto or observe it.
 *
 * The asset route is security-critical: it serves ONLY from the harness's own
 * package root after a containment check, and only image types.
 */

import { errorMessage } from '@dirijen/protocol';
import type { AdapterInstallRequest } from '@dirijen/web-sdk';
import * as v from 'valibot';
import { builtinIntegrationTargets } from '../builtin-tools.ts';
import { decorateAdapterInfo } from '../client-state.ts';
import { HttpError } from '../http.ts';
import { parseJsonBody, parseQuery, type WireModule } from '../router.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';

const modelsQuerySchema = v.object({
  refresh: v.optional(v.string()),
});

const nativeQuerySchema = v.object({
  cwd: v.optional(v.string()),
});

const installSchema = v.object({
  source: v.pipe(
    v.string(),
    v.transform((value) => value.trim()),
    v.minLength(1),
  ),
  kind: v.optional(v.picklist(['path', 'package'])),
  preview: v.optional(v.boolean()),
  overwrite: v.optional(v.boolean()),
  settings: v.optional(v.record(v.string(), v.unknown())),
});

const settingsSchema = v.object({
  settings: v.record(v.string(), v.unknown()),
});

const disableQuerySchema = v.object({
  force: v.optional(v.string()),
});

const integrationsQuerySchema = v.object({
  cwd: v.optional(v.string()),
});

const integrationInstallSchema = v.object({
  adapterId: v.optional(
    v.pipe(
      v.string(),
      v.transform((value) => value.trim()),
      v.minLength(1),
    ),
  ),
  integrationId: v.optional(
    v.pipe(
      v.string(),
      v.transform((value) => value.trim()),
      v.minLength(1),
    ),
  ),
  cwd: v.optional(v.string()),
});

function requireManager(
  services: Parameters<WireModule['register']>[1],
): NonNullable<Parameters<WireModule['register']>[1]['harnesses']> {
  const manager = services.harnesses;
  if (manager === undefined) {
    throw new HttpError(501, 'NOT_IMPLEMENTED', 'this host has no harness control plane');
  }
  return manager;
}

export const adapterRoutes: WireModule = {
  name: 'adapters',
  register(app, services) {
    const { dirijen, hooks } = services;

    /** Attach icon URLs so one call gives a UI everything it needs to render. */
    const decorate = (info: Parameters<typeof decorateAdapterInfo>[0]) => {
      const decorated = decorateAdapterInfo(info);
      return services.harnesses === undefined ? decorated : services.harnesses.decorate(decorated);
    };

    app.get('/api/adapters', async (c) => {
      const list = (await dirijen.adapters.list()).map(decorate);
      return c.json(list);
    });

    // Control plane — declared BEFORE `/api/adapters/:id` so the literal wins.
    app.get('/api/adapters/catalog', async (c) => {
      const adapters = await requireManager(services).list();
      return c.json({ adapters });
    });

    app.post('/api/adapters/install', async (c) => {
      const manager = requireManager(services);
      const body = (await parseJsonBody(c, installSchema)) as AdapterInstallRequest;
      if (body.preview === true) return c.json(await manager.preview(body));
      return c.json(await manager.install(body));
    });

    app.get('/api/adapters/integrations', async (c) => {
      const q = parseQuery(c, integrationsQuerySchema);
      const cwd = q.cwd?.trim() || services.cwd;
      const targets = await builtinIntegrationTargets();
      const adapters = await dirijen.adapters.list();
      const rows = await Promise.all(
        adapters.map(async (adapter) => ({
          adapterId: adapter.id,
          displayName: adapter.name,
          statuses: await dirijen.adapters.inspectIntegrations(adapter.id, { targets, cwd }).catch(() =>
            targets.map((target) => ({
              id: target.id,
              kind: target.kind,
              installed: false,
              supported: false,
              detail: 'Could not inspect this harness.',
            })),
          ),
        })),
      );
      return c.json({
        integrations: targets.map((target) => ({
          id: target.id,
          kind: target.kind,
          name: target.name,
          title: target.title ?? target.name,
          ...(target.description === undefined ? {} : { description: target.description }),
        })),
        adapters: rows,
      });
    });

    app.post('/api/adapters/integrations/install', async (c) => {
      const body = await parseJsonBody(c, integrationInstallSchema, { optional: true });
      const targets = await builtinIntegrationTargets();
      const allAdapters = await dirijen.adapters.list();
      const selectedAdapters = body?.adapterId
        ? allAdapters.filter((adapter) => adapter.id === body.adapterId)
        : allAdapters;
      if (body?.adapterId !== undefined && selectedAdapters.length === 0) {
        throw new HttpError(404, 'ADAPTER_NOT_FOUND', `no adapter '${body.adapterId}'`);
      }
      const selectedTargets = body?.integrationId
        ? targets.filter((target) => target.id === body.integrationId)
        : targets;
      if (body?.integrationId !== undefined && selectedTargets.length === 0) {
        throw new HttpError(404, 'NOT_FOUND', `no built-in integration '${body.integrationId}'`);
      }
      const cwd = body?.cwd?.trim() || services.cwd;
      const before = await runBeforeHook(
        hooks,
        'adapter.beforeIntegrationInstall',
        {
          adapterIds: selectedAdapters.map((adapter) => adapter.id),
          integrationIds: selectedTargets.map((target) => target.id),
          cwd,
        },
        { status: 409, code: 'INVALID_STATE', reason: 'integration install blocked by plugin hook' },
      );
      const adapterIds = new Set(before.adapterIds);
      const integrationIds = new Set(before.integrationIds);
      const adaptersToInstall = allAdapters.filter((adapter) => adapterIds.has(adapter.id));
      const targetsToInstall = targets.filter((target) => integrationIds.has(target.id));
      const results: Array<{
        adapterId: string;
        integrationId: string;
        ok: boolean;
        status?: unknown;
        error?: string;
      }> = [];
      for (const adapter of adaptersToInstall) {
        for (const target of targetsToInstall) {
          try {
            const status = await dirijen.adapters.installIntegration(adapter.id, { target, cwd });
            results.push({ adapterId: adapter.id, integrationId: target.id, ok: true, status });
          } catch (error) {
            results.push({
              adapterId: adapter.id,
              integrationId: target.id,
              ok: false,
              error: errorMessage(error, 'Install failed'),
            });
          }
        }
      }
      const after = await runAfterHook(hooks, 'adapter.afterIntegrationInstall', { results });
      return c.json(after);
    });

    app.get('/api/adapters/:id', async (c) => {
      const info = await dirijen.adapters.get(c.req.param('id'));
      return c.json(decorate(info));
    });

    app.get('/api/adapters/:id/models', async (c) => {
      const q = parseQuery(c, modelsQuerySchema);
      const refresh = q.refresh === '1' || q.refresh === 'true';
      return c.json(await dirijen.adapters.models(c.req.param('id'), { refresh }));
    });

    app.get('/api/adapters/:id/quota', async (c) => {
      return c.json(await dirijen.adapters.quota(c.req.param('id')));
    });

    app.get('/api/adapters/:id/native', async (c) => {
      const q = parseQuery(c, nativeQuerySchema);
      return c.json(await dirijen.adapters.listNative(c.req.param('id'), q.cwd ? { cwd: q.cwd } : {}));
    });

    app.get('/api/adapters/:id/commands', async (c) => {
      const q = parseQuery(c, nativeQuerySchema);
      return c.json(await dirijen.adapters.commands(c.req.param('id'), q.cwd ? { cwd: q.cwd } : {}));
    });

    app.get('/api/adapters/:id/mcp', async (c) => {
      const q = parseQuery(c, nativeQuerySchema);
      return c.json(await dirijen.adapters.mcpServers(c.req.param('id'), q.cwd ? { cwd: q.cwd } : {}));
    });

    app.post('/api/adapters/:id/login', async (c) => {
      const id = c.req.param('id');
      const hooked = await runBeforeHook(
        services.hooks,
        'adapter.beforeLogin',
        { adapterId: id },
        { status: 400, code: 'INVALID_BODY', reason: 'adapter login blocked by plugin hook' },
      );
      const result = await dirijen.adapters.login(hooked.adapterId);
      const after = await runAfterHook(services.hooks, 'adapter.afterLogin', {
        adapterId: hooked.adapterId,
        result,
      });
      return c.json(after.result);
    });

    app.post('/api/adapters/:id/enable', async (c) => {
      const manager = requireManager(services);
      return c.json(await manager.enable(c.req.param('id')));
    });

    app.post('/api/adapters/:id/disable', async (c) => {
      const manager = requireManager(services);
      const q = parseQuery(c, disableQuerySchema);
      const force = q.force === '1' || q.force === 'true';
      return c.json(await manager.disable(c.req.param('id'), { force }));
    });

    app.post('/api/adapters/:id/reload', async (c) => {
      const manager = requireManager(services);
      return c.json(await manager.reload(c.req.param('id')));
    });

    app.post('/api/adapters/:id/probe', async (c) => {
      const manager = requireManager(services);
      return c.json(await manager.probe(c.req.param('id')));
    });

    app.patch('/api/adapters/:id/settings', async (c) => {
      const manager = requireManager(services);
      const body = await parseJsonBody(c, settingsSchema);
      return c.json(await manager.updateSettings(c.req.param('id'), body.settings));
    });

    app.delete('/api/adapters/:id', async (c) => {
      const manager = requireManager(services);
      return c.json(await manager.uninstall(c.req.param('id')));
    });

    /**
     * One brand mark from a harness's own package.
     *
     * `readIcon` delegates to `readContainedIcon` (`splitSafeSubpath` + `realpath` +
     * `O_NOFOLLOW` bounded read), so traversal, symlinks and oversized files are
     * refused before allocating full memory.
     */
    app.get('/api/adapters/:id/assets/:file{.+}', async (c) => {
      const manager = requireManager(services);
      const icon = await manager.readIcon(c.req.param('id'), c.req.param('file'));
      if (icon === null) throw new HttpError(404, 'NOT_FOUND', 'asset not found');
      const ifNoneMatch = c.req.header('if-none-match');
      if (ifNoneMatch !== undefined && ifNoneMatch === icon.etag) {
        return c.body(null, 304, { etag: icon.etag, 'cache-control': 'no-cache' });
      }
      return c.body(new Uint8Array(icon.body), 200, {
        'content-type': icon.mime,
        'content-length': String(icon.body.byteLength),
        'cache-control': 'no-cache',
        etag: icon.etag,
        'x-content-type-options': 'nosniff',
      });
    });
  },
};
