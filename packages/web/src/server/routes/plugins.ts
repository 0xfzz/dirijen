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

import { join, resolve } from 'node:path';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { assetMimeTypeFor, hasGrantedCapability } from '@dirijen/web-sdk';
import {
  PLUGIN_DIST_DIR,
  type PluginKvScope,
  pluginDistAssetPathFromUrl,
  resolvePluginOrder,
} from '@dirijen/web-sdk/server';
import * as v from 'valibot';
import { readBoundedFile, splitSafeSubpath } from '../files/fs-safety.ts';
import { classifyInstallSource, packageRootOf } from '../harnesses/installer.ts';
import { HttpError } from '../http.ts';
import { binaryResponseHeaders } from '../http-response.ts';
import { layerForSource, readPluginManifest } from '../plugins/discovery.ts';
import type { PluginManager } from '../plugins/manager.ts';
import {
  createFsPluginStorage,
  type PluginStoragePort,
  userPluginsDirFromSources,
} from '../plugins/storage.ts';
import { parseBoolQuery } from '../query.ts';
import { parseJsonBody, parseQuery, type WireModule } from '../router.ts';
import { trimmedNonEmptyString } from '../schema-primitives.ts';
import { SECURITY_RESPONSE_HEADERS } from '../security-headers.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';
import { registerPluginAutoRoutes } from './mentions/plugin-auto-routes.ts';

const MAX_ASSET_BYTES = 4 * 1024 * 1024;

/** Install from a local folder (`path`) or an already-installed package (`package`), never both. */
const pluginInstallSchema = v.pipe(
  v.object({
    path: v.optional(trimmedNonEmptyString),
    package: v.optional(trimmedNonEmptyString),
    overwrite: v.optional(v.boolean()),
    preview: v.optional(v.boolean()),
  }),
  v.check(
    (body) => (body.path === undefined) !== (body.package === undefined),
    'provide exactly one of path or package',
  ),
);

const reorderSchema = v.object({
  order: v.array(v.string()),
});

const pluginSettingsBodySchema = v.object({
  settings: v.record(v.string(), v.unknown()),
});

const listQuerySchema = v.object({
  status: v.optional(v.string()),
});

const KV_SCOPE_RE = /^(?:global|(?:workspace|session):[A-Za-z0-9._:-]+)$/;
const KV_MAX_KEY_LEN = 256;

function parseKvScope(raw: string | undefined): PluginKvScope {
  const scope = raw === undefined || raw === '' ? 'global' : raw;
  if (!KV_SCOPE_RE.test(scope)) {
    throw new HttpError(400, 'INVALID_QUERY', `invalid plugin KV scope '${scope}'`);
  }
  return scope as PluginKvScope;
}

const kvPutSchema = v.object({
  scope: v.optional(v.string()),
  key: v.pipe(trimmedNonEmptyString, v.maxLength(KV_MAX_KEY_LEN)),
  value: v.unknown(),
});

const kvQuerySchema = v.object({
  scope: v.optional(v.string()),
  key: v.optional(v.string()),
});

function contentSecurityForPlugin(): Record<string, string> {
  return { ...SECURITY_RESPONSE_HEADERS, 'cache-control': 'no-store' };
}

async function computePluginAssetRev(
  plugin: {
    readonly id: string;
    readonly sourcePath: string;
    readonly loadOrder: number;
    readonly clientUrl?: string;
    readonly stylesUrl?: string;
  },
  fs: FileSystem,
): Promise<string | undefined> {
  if (plugin.clientUrl === undefined && plugin.stylesUrl === undefined) return undefined;
  const parts: string[] = [String(plugin.loadOrder)];
  for (const url of [plugin.clientUrl, plugin.stylesUrl]) {
    const rel = pluginDistAssetPathFromUrl(plugin.id, url);
    if (rel === null) continue;
    const target = join(plugin.sourcePath, PLUGIN_DIST_DIR, ...rel.split('/'));
    const info = await fs.stat(target).catch(() => null);
    if (info !== null) {
      parts.push(`${Math.trunc(info.mtimeMs)}-${info.size}`);
    }
  }
  return parts.join('.');
}

export interface PluginRoutesOptions {
  /** Install/uninstall storage; defaults to the user-tier source directory. */
  readonly storage?: PluginStoragePort;
  /** Injectable filesystem port; defaults to the platform binding / wire fs. */
  readonly fs?: FileSystem;
}

/**
 * Where the plugin to install lives. A `package` spec is resolved from the host's own installed packages
 * (nothing is downloaded and no install script runs), then handled exactly like a local folder.
 */
async function resolveInstallSource(
  body: { readonly path?: string | undefined; readonly package?: string | undefined },
  cwd: string,
  fs: FileSystem,
): Promise<string> {
  // A bare `path` that is not a folder on this host is read as a package name, as for harness installs.
  const target =
    body.path !== undefined
      ? await classifyInstallSource(body.path, cwd, undefined, fs)
      : ({ kind: 'package', specifier: body.package ?? '' } as const);
  if (target.kind === 'path') return target.path;
  const specifier = target.specifier;
  const root = await packageRootOf(specifier, cwd, fs);
  if (root === null) {
    throw new HttpError(400, 'INVALID_BODY', `package '${specifier}' is not installed on this host`);
  }
  return root;
}

export function createPluginRoutesModule(
  manager: PluginManager,
  options: PluginRoutesOptions = {},
): WireModule {
  const storage = options.storage ?? createFsPluginStorage(userPluginsDirFromSources(manager.sources));
  return {
    name: 'plugins',
    register(app, services) {
      const fs = options.fs ?? services.fs ?? nodeFileSystem;
      app.get('/api/plugins', (c) => {
        const q = parseQuery(c, listQuerySchema);
        const plugins = manager.list();
        const filtered = q.status ? plugins.filter((p) => p.status === q.status) : plugins;
        return c.json({ plugins: filtered, safeMode: manager.safeMode }, 200);
      });

      app.get('/api/plugins/agent-tools', async (c) => {
        const guided = await manager.agentToolDispatcher.guide({});
        if (!guided.ok || !('plugins' in guided)) {
          throw new HttpError(
            503,
            'INVALID_STATE',
            guided.ok ? 'invalid plugin guide response' : guided.error.message,
          );
        }
        const plugins = guided.plugins.map((plugin) => ({
          id: plugin.id,
          displayName: plugin.displayName,
          ...(plugin.description !== undefined ? { description: plugin.description } : {}),
          ...(plugin.summary !== undefined ? { summary: plugin.summary } : {}),
          toolNames: plugin.toolNames,
          tools: plugin.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            readOnly: tool.readOnly,
            destructive: tool.destructive,
          })),
          ...(plugin.stateScopes !== undefined ? { stateScopes: plugin.stateScopes } : {}),
          readOnly: plugin.readOnly,
          destructive: plugin.destructive,
          hasGuide: plugin.hasGuide,
          ...(plugin.agent !== undefined ? { agent: plugin.agent } : {}),
          autoMode: manager.agentToolDispatcher.autoModes?.get(plugin.id) ?? 'mention',
        }));
        return c.json({ plugins });
      });
      registerPluginAutoRoutes(app, manager);

      app.get('/api/plugins/bootstrap', async (c) => {
        const querySafe = parseBoolQuery(c.req.query('safeMode'), 'safeMode');
        const effectiveSafeMode = manager.safeMode || querySafe;
        const active = manager.manager.activeClientPlugins();
        const visible = effectiveSafeMode ? active.filter((p) => p.layer === 'builtin') : active;
        const plugins = await Promise.all(
          visible.map(async (p) => {
            const rev = await computePluginAssetRev(p, fs);
            return {
              id: p.id,
              layer: p.layer,
              priority: p.priority,
              loadOrder: p.loadOrder,
              ...(rev !== undefined ? { rev } : {}),
              ...(p.clientUrl !== undefined ? { clientUrl: p.clientUrl } : {}),
              ...(p.stylesUrl !== undefined ? { stylesUrl: p.stylesUrl } : {}),
              settings: p.settings,
            };
          }),
        );
        return c.json({ plugins, safeMode: effectiveSafeMode }, 200);
      });

      app.post('/api/plugins/install', async (c) => {
        const body = await parseJsonBody(c, pluginInstallSchema);
        const source = await resolveInstallSource(body, manager.cwd, fs);
        const info = await fs.stat(source).catch(() => null);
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
          version: manifest.version ?? '0.0.0',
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
        if ((await storage.exists(userDir)) && !before.overwrite) {
          throw new HttpError(409, 'CONFLICT', `plugin '${manifest.id}' is already installed`);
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
          // `harness:provider` contributions register live through the harness
          // manager, so no plugin install needs a restart any more.
          restartRequired: false,
        });
        manager.events.publish(manifest.id, 'plugin.lifecycle', {
          action: 'installed',
          pluginId: manifest.id,
          status: snapshot?.status ?? 'active',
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
        manager.events.publish('host', 'plugin.lifecycle', {
          action: 'reordered',
          order: before.order,
        });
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
          restartRequired: false,
        });
        manager.events.publish(snapshot.id, 'plugin.lifecycle', {
          action: 'enabled',
          pluginId: snapshot.id,
          status: snapshot.status,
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
        manager.events.publish(snapshot.id, 'plugin.lifecycle', {
          action: 'disabled',
          pluginId: snapshot.id,
          status: snapshot.status,
        });
        return c.json({ plugin: after.plugin, restartRequired: after.restartRequired }, 200);
      });

      app.post('/api/plugins/:id/reload', async (c) => {
        const id = c.req.param('id');
        const current = manager.manager.get(id);
        await runBeforeHook(
          manager.hooks,
          'plugin.beforeReload',
          { pluginId: current.id },
          { status: 409, code: 'INVALID_STATE', reason: 'plugin reload blocked by plugin hook' },
        );
        let snapshot = current;
        if (current.status === 'active') {
          await manager.manager.disable(id);
          snapshot = await manager.manager.enable(id);
        }
        const rev = await computePluginAssetRev(snapshot, fs);
        const after = await runAfterHook(manager.hooks, 'plugin.afterReload', {
          plugin: snapshot,
          ...(rev !== undefined ? { rev } : {}),
        });
        manager.events.publish(id, 'plugin.lifecycle', {
          action: 'reloaded',
          pluginId: id,
          status: snapshot.status,
          ...(after.rev !== undefined ? { rev: after.rev } : {}),
        });
        return c.json({ plugin: after.plugin, ...(after.rev !== undefined ? { rev: after.rev } : {}) }, 200);
      });

      app.patch('/api/plugins/:id/settings', async (c) => {
        const body = await parseJsonBody(c, pluginSettingsBodySchema);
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
        manager.events.publish(id, 'plugin.lifecycle', {
          action: 'uninstalled',
          pluginId: id,
        });
        return c.body(null, 204);
      });

      const requireKvCap = (id: string): void => {
        const plugin = manager.manager.get(id);
        if (!hasGrantedCapability(plugin.grantedCaps, 'storage:kv')) {
          throw new HttpError(
            403,
            'CAPABILITY_DENIED',
            `plugin '${id}' lacks capability 'storage:kv' required for plugin storage`,
          );
        }
      };

      app.get('/api/plugins/:id/kv', (c) => {
        const id = c.req.param('id');
        requireKvCap(id);
        const q = parseQuery(c, kvQuerySchema);
        const scope = parseKvScope(q.scope);
        const db = manager.scopedDb(id);
        if (q.key !== undefined && q.key.trim() !== '') {
          const key = q.key.trim();
          const value = db.get(key, scope);
          return c.json({ scope, key, value }, 200);
        }
        return c.json({ scope, entries: db.all(scope) }, 200);
      });

      app.put('/api/plugins/:id/kv', async (c) => {
        const id = c.req.param('id');
        requireKvCap(id);
        const body = await parseJsonBody(c, kvPutSchema);
        const scope = parseKvScope(body.scope);
        const db = manager.scopedDb(id);
        db.set(body.key, body.value, scope);
        manager.events.publish(id, 'plugin.kv.updated', {
          scope,
          key: body.key,
          value: body.value,
        });
        return c.json({ scope, key: body.key, value: body.value }, 200);
      });

      app.delete('/api/plugins/:id/kv', (c) => {
        const id = c.req.param('id');
        requireKvCap(id);
        const q = parseQuery(c, kvQuerySchema);
        const scope = parseKvScope(q.scope);
        const key = q.key?.trim() ?? '';
        if (key === '') {
          throw new HttpError(400, 'INVALID_QUERY', 'query parameter key is required');
        }
        const db = manager.scopedDb(id);
        const deleted = db.delete(key, scope);
        if (deleted) {
          manager.events.publish(id, 'plugin.kv.updated', {
            scope,
            key,
            deleted: true,
          });
        }
        return c.json({ deleted }, 200);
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

        const distRoot = resolve(plugin.sourcePath, PLUGIN_DIST_DIR);
        const target = join(distRoot, ...segments);

        const read = await readBoundedFile(target, MAX_ASSET_BYTES, undefined, fs);
        if (!read.ok) throw new HttpError(404, 'NOT_FOUND', 'asset not found');

        const type = assetMimeTypeFor(target);
        return c.body(
          new Uint8Array(read.buffer),
          200,
          binaryResponseHeaders({
            contentType: type,
            contentLength: read.buffer.length,
            headers: contentSecurityForPlugin(),
          }),
        );
      });

      // Mounted after host control-plane routes so `/api/plugins/*` control
      // endpoints always take precedence over plugin sub-apps under `/api/plugins/<id>`.
      manager.mountRoutes(app);
    },
  };
}
