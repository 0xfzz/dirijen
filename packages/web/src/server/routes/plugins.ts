/**
 * `/api/plugins/*` control plane (PRD §8.2).
 *
 * Mounted behind the wire's global auth middleware (`app.use('/api/*', …)`),
 * which also enforces same-origin/CSRF for cookie-authenticated mutations), so
 * every handler here operates on an authenticated principal. The module also
 * mounts the sub-apps plugins staged during `onStart`.
 *
 * The asset route is the security-critical one: it serves ONLY from a plugin's
 * `dist/`, after a containment check that rejects traversal, backslashes, NUL
 * bytes, and symlinked leaves (`openSafeRegularFile` uses `O_NOFOLLOW`).
 */

import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assetMimeTypeFor, type DirijenPluginManifest } from '@dirijen/web-sdk';
import { resolvePluginOrder } from '@dirijen/web-sdk/server';
import * as v from 'valibot';
import { isPathInside, readBoundedFile, splitSafeSubpath } from '../files/fs-safety.ts';
import { HttpError } from '../http.ts';
import { layerForSource, readPluginManifest } from '../plugins/discovery.ts';
import type { PluginManager } from '../plugins/manager.ts';
import {
  createFsPluginStorage,
  type PluginStoragePort,
  userPluginsDirFromSources,
} from '../plugins/storage.ts';
import { parseJsonBody, parseQuery, type WireModule } from '../router.ts';
import { SECURITY_RESPONSE_HEADERS } from '../security-headers.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';

const MAX_ASSET_BYTES = 4 * 1024 * 1024;

const installSchema = v.object({
  path: v.pipe(
    v.string(),
    v.transform((s) => s.trim()),
    v.minLength(1),
  ),
  overwrite: v.optional(v.boolean()),
  preview: v.optional(v.boolean()),
});

const reorderSchema = v.object({
  order: v.array(v.string()),
});

const settingsSchema = v.object({
  settings: v.record(v.string(), v.unknown()),
});

const listQuerySchema = v.object({
  status: v.optional(v.string()),
});

function contentSecurityForPlugin(): Record<string, string> {
  return { ...SECURITY_RESPONSE_HEADERS, 'cache-control': 'no-store' };
}

export interface PluginRoutesOptions {
  /** Install/uninstall storage; defaults to the user-tier source directory. */
  readonly storage?: PluginStoragePort;
}

export function createPluginRoutesModule(
  manager: PluginManager,
  options: PluginRoutesOptions = {},
): WireModule {
  const storage = options.storage ?? createFsPluginStorage(userPluginsDirFromSources(manager.sources));
  return {
    name: 'plugins',
    register(app) {
      app.get('/api/plugins', (c) => {
        const q = parseQuery(c, listQuerySchema);
        const plugins = manager.list();
        const filtered = q.status ? plugins.filter((p) => p.status === q.status) : plugins;
        return c.json({ plugins: filtered, safeMode: manager.safeMode }, 200);
      });

      app.get('/api/plugins/bootstrap', (c) => {
        const querySafe = c.req.query('safeMode') === '1' || c.req.query('safeMode') === 'true';
        const effectiveSafeMode = manager.safeMode || querySafe;
        const active = manager.manager.activeClientPlugins();
        const plugins = (effectiveSafeMode ? active.filter((p) => p.layer === 'builtin') : active).map(
          (p) => ({
            id: p.id,
            layer: p.layer,
            priority: p.priority,
            loadOrder: p.loadOrder,
            ...(p.clientUrl !== undefined ? { clientUrl: p.clientUrl } : {}),
            ...(p.stylesUrl !== undefined ? { stylesUrl: p.stylesUrl } : {}),
            settings: p.settings,
          }),
        );
        return c.json({ plugins, safeMode: effectiveSafeMode }, 200);
      });

      app.post('/api/plugins/install', async (c) => {
        const body = await parseJsonBody(c, installSchema);
        const source = resolve(body.path);
        const info = await stat(source).catch(() => null);
        if (!info?.isDirectory()) {
          throw new HttpError(400, 'INVALID_BODY', `plugin path is not a directory: ${source}`);
        }
        const manifest = await readPluginManifest(source);
        if (!manifest) {
          throw new HttpError(400, 'INVALID_BODY', `no valid plugin manifest in ${source}`);
        }

        const manifestPreview = {
          id: manifest.id,
          displayName: manifest.displayName,
          version: (manifest as DirijenPluginManifest & { version?: string }).version ?? '0.0.0',
          capabilities: manifest.capabilities ?? [],
          requires: manifest.requires ?? [],
          settingsSchema: manifest.settingsSchema ?? null,
          sourcePath: source,
        };

        if (body.preview === true) {
          return c.json({ plugin: manifestPreview, preview: true, restartRequired: false }, 200);
        }

        const before = await runBeforeHook(
          manager.hooks,
          'plugin.beforeInstall',
          { pluginId: manifest.id, sourcePath: source, overwrite: body.overwrite === true, manifest },
          { status: 409, code: 'INVALID_STATE', reason: 'plugin install blocked by plugin hook' },
        );

        const userDir = storage.targetFor(manifest.id);
        if (userDir === null) {
          throw new HttpError(409, 'CONFLICT', 'no user plugin directory is configured');
        }
        if (await storage.exists(userDir)) {
          if (!before.overwrite) {
            throw new HttpError(409, 'CONFLICT', `plugin '${manifest.id}' is already installed`);
          }
        }
        await storage.install(before.sourcePath, userDir);

        // The installed plugin always lives in the host-controlled user tier;
        // the effective layer is derived from that source, never from the
        // client-supplied manifest, so a manifest claiming `builtin` cannot
        // self-promote into trusted capabilities or bypass --safe-mode.
        const resolvedOrder = resolvePluginOrder([
          { manifest, layer: layerForSource('user'), root: userDir, source: 'user' },
        ]);
        const resolvedPlugin = resolvedOrder.order[0] ?? resolvedOrder.errors[0];
        const snapshot = resolvedPlugin ? await manager.manager.registerPlugin(resolvedPlugin) : undefined;
        const after = await runAfterHook(manager.hooks, 'plugin.afterInstall', {
          plugin: snapshot ?? { ...manifestPreview, sourcePath: userDir },
          restartRequired: snapshot?.capabilities.includes('harness:provider') ?? false,
        });

        return c.json(
          {
            plugin: after.plugin,
            restartRequired: after.restartRequired,
          },
          201,
        );
      });

      app.post('/api/plugins/reorder', async (c) => {
        const body = await parseJsonBody(c, reorderSchema);
        const before = await runBeforeHook(
          manager.hooks,
          'plugin.beforeReorder',
          { order: body.order },
          { status: 409, code: 'INVALID_STATE', reason: 'plugin reorder blocked by plugin hook' },
        );
        const plugins = manager.manager.reorder(before.order);
        const after = await runAfterHook(manager.hooks, 'plugin.afterReorder', { plugins });
        return c.json({ plugins: after.plugins }, 200);
      });

      app.post('/api/plugins/:id/enable', async (c) => {
        const plugin = manager.manager.get(c.req.param('id'));
        await runBeforeHook(
          manager.hooks,
          'plugin.beforeEnable',
          { pluginId: plugin.id },
          { status: 409, code: 'INVALID_STATE', reason: 'plugin enable blocked by plugin hook' },
        );
        const snapshot = await manager.manager.enable(plugin.id);
        const after = await runAfterHook(manager.hooks, 'plugin.afterEnable', {
          plugin: snapshot,
          restartRequired: snapshot.capabilities.includes('harness:provider'),
        });
        return c.json({ plugin: after.plugin, restartRequired: after.restartRequired }, 200);
      });

      app.post('/api/plugins/:id/disable', async (c) => {
        const plugin = manager.manager.get(c.req.param('id'));
        await runBeforeHook(
          manager.hooks,
          'plugin.beforeDisable',
          { pluginId: plugin.id },
          { status: 409, code: 'INVALID_STATE', reason: 'plugin disable blocked by plugin hook' },
        );
        const snapshot = await manager.manager.disable(plugin.id);
        const after = await runAfterHook(manager.hooks, 'plugin.afterDisable', {
          plugin: snapshot,
          restartRequired: false,
        });
        return c.json({ plugin: after.plugin, restartRequired: after.restartRequired }, 200);
      });

      app.patch('/api/plugins/:id/settings', async (c) => {
        const body = await parseJsonBody(c, settingsSchema);
        const id = c.req.param('id');
        manager.manager.get(id);
        const before = await runBeforeHook(
          manager.hooks,
          'plugin.beforeUpdateSettings',
          { pluginId: id, settings: body.settings },
          { status: 400, code: 'INVALID_BODY', reason: 'plugin settings update rejected by plugin hook' },
        );
        manager.manager.updateSettings(id, before.settings);
        const after = await runAfterHook(manager.hooks, 'plugin.afterUpdateSettings', {
          plugin: manager.manager.get(id),
        });
        return c.json({ plugin: after.plugin }, 200);
      });

      app.delete('/api/plugins/:id', async (c) => {
        const id = c.req.param('id');
        const plugin = manager.manager.get(id);
        await runBeforeHook(
          manager.hooks,
          'plugin.beforeUninstall',
          { pluginId: id, sourcePath: plugin.sourcePath },
          { status: 409, code: 'INVALID_STATE', reason: 'plugin uninstall blocked by plugin hook' },
        );
        await manager.manager.remove(id);
        // An external plugin installed under the user dir is removed with it.
        await storage.uninstall(plugin.sourcePath);
        await runAfterHook(manager.hooks, 'plugin.afterUninstall', {
          pluginId: id,
          sourcePath: plugin.sourcePath,
        });
        return c.body(null, 204);
      });

      app.get('/api/plugins/:id/assets/:file{.+}', async (c) => {
        const id = c.req.param('id');
        const plugin = manager.manager.list().find((p) => p.id === id);
        // Unknown plugin: 404, never reveal the filesystem.
        if (!plugin) throw new HttpError(404, 'NOT_FOUND', `unknown plugin '${id}'`);

        const raw = c.req.param('file');
        const segments = splitSafeSubpath(raw, { allowEmpty: false });
        if (!segments) {
          throw new HttpError(404, 'NOT_FOUND', 'asset path is not allowed');
        }

        const distRoot = resolve(plugin.sourcePath, 'dist');
        const target = join(distRoot, ...segments);
        if (!isPathInside(distRoot, target)) {
          throw new HttpError(404, 'NOT_FOUND', 'asset path is not allowed');
        }

        const read = await readBoundedFile(target, MAX_ASSET_BYTES);
        if (!read.ok) throw new HttpError(404, 'NOT_FOUND', 'asset not found');

        const type = assetMimeTypeFor(target);
        return c.body(new Uint8Array(read.buffer), 200, {
          ...contentSecurityForPlugin(),
          'content-type': type,
          'content-length': String(read.buffer.length),
        });
      });

      // Mounted after host control-plane routes so `/api/plugins/*` control
      // endpoints always take precedence over plugin sub-apps under `/api/plugins/<id>`.
      manager.mountRoutes(app);
    },
  };
}
