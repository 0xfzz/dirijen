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

import { cp, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import type { DirijenPluginManifest } from '@dirijen/web-sdk';
import { resolvePluginOrder } from '@dirijen/web-sdk/server';
import * as v from 'valibot';
import { isPathInside, readBoundedFile, splitSafeSubpath } from '../files/fs-safety.ts';
import { HttpError } from '../http.ts';
import { layerForSource, readPluginManifest } from '../plugins/discovery.ts';
import type { PluginManager } from '../plugins/manager.ts';
import { parseJsonBody, parseQuery, type WireModule } from '../router.ts';
import { SECURITY_RESPONSE_HEADERS } from '../security-headers.ts';

const MAX_ASSET_BYTES = 4 * 1024 * 1024;

const ASSET_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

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

export function createPluginRoutesModule(manager: PluginManager): WireModule {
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

        const userDir = join(homedir(), '.dirijen', 'plugins', manifest.id);
        const exists = await stat(userDir).catch(() => null);
        if (exists) {
          if (!body.overwrite) {
            throw new HttpError(409, 'CONFLICT', `plugin '${manifest.id}' is already installed`);
          }
          await rm(userDir, { recursive: true, force: true });
        }
        await cp(source, userDir, { recursive: true });

        // The installed plugin always lives in the host-controlled user tier;
        // the effective layer is derived from that source, never from the
        // client-supplied manifest, so a manifest claiming `builtin` cannot
        // self-promote into trusted capabilities or bypass --safe-mode.
        const resolvedOrder = resolvePluginOrder([
          { manifest, layer: layerForSource('user'), root: userDir, source: 'user' },
        ]);
        const resolvedPlugin = resolvedOrder.order[0] ?? resolvedOrder.errors[0];
        const snapshot = resolvedPlugin ? await manager.manager.registerPlugin(resolvedPlugin) : undefined;

        return c.json(
          {
            plugin: snapshot ?? { ...manifestPreview, sourcePath: userDir },
            restartRequired: snapshot?.capabilities.includes('harness:provider') ?? false,
          },
          201,
        );
      });

      app.post('/api/plugins/reorder', async (c) => {
        const body = await parseJsonBody(c, reorderSchema);
        return c.json({ plugins: manager.manager.reorder(body.order) }, 200);
      });

      app.post('/api/plugins/:id/enable', async (c) => {
        const plugin = manager.manager.get(c.req.param('id'));
        const snapshot = await manager.manager.enable(plugin.id);
        return c.json(
          { plugin: snapshot, restartRequired: snapshot.capabilities.includes('harness:provider') },
          200,
        );
      });

      app.post('/api/plugins/:id/disable', async (c) => {
        const plugin = manager.manager.get(c.req.param('id'));
        const snapshot = await manager.manager.disable(plugin.id);
        return c.json({ plugin: snapshot, restartRequired: false }, 200);
      });

      app.patch('/api/plugins/:id/settings', async (c) => {
        const body = await parseJsonBody(c, settingsSchema);
        const id = c.req.param('id');
        manager.manager.get(id);
        manager.manager.updateSettings(id, body.settings);
        return c.json({ plugin: manager.manager.get(id) }, 200);
      });

      app.delete('/api/plugins/:id', async (c) => {
        const id = c.req.param('id');
        const plugin = manager.manager.get(id);
        await manager.manager.remove(id);
        // An external plugin installed under the user dir is removed with it.
        const userRoot = join(homedir(), '.dirijen', 'plugins');
        if (isPathInside(userRoot, resolve(plugin.sourcePath))) {
          await rm(plugin.sourcePath, { recursive: true, force: true });
        }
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

        const type = ASSET_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream';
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
