/**
 * Plugin boot isolation: a hook that throws or hangs is quarantined and its
 * partial hook/provider registrations are rolled back before later plugins boot.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as v from 'valibot';
import { startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import type { PluginSource } from '../src/server/plugins/discovery.ts';

const waitFor = async (predicate: () => boolean, timeoutMs = 1500): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition not reached before timeout');
};

async function writePlugin(
  root: string,
  id: string,
  onStart: string,
  capabilities: readonly string[],
): Promise<void> {
  const pluginDir = join(root, id);
  await mkdir(join(pluginDir, 'dist'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id,
      displayName: id,
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities,
    }),
  );
  await writeFile(join(pluginDir, 'dist', 'server.mjs'), onStart);
}

test('throwing and hung plugin hooks are quarantined and roll back registrations', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-plugin-isolation-'));
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-plugin-isolation-state-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  });

  await writePlugin(
    root,
    'a-throw',
    `
      export function onStart(ctx) {
        ctx.hooks.use('session.beforePrompt', async (payload, next) => next(payload), { id: 'a-throw:leak' });
        ctx.harness.registerProvider({ id: 'leaked-throw' });
        throw new Error('boom');
      }
    `,
    ['hooks:core', 'harness:provider'],
  );
  await writePlugin(
    root,
    'b-hang',
    `
      export async function onStart(ctx) {
        ctx.hooks.use('session.beforePrompt', async (payload, next) => next(payload), { id: 'b-hang:leak' });
        ctx.harness.registerProvider({ id: 'leaked-hang' });
        await new Promise(() => {});
      }
    `,
    ['hooks:core', 'harness:provider'],
  );
  await writePlugin(
    root,
    'c-late',
    `
      export async function onStart(ctx) {
        await new Promise((resolve) => setTimeout(resolve, 120));
        try {
          ctx.hooks.use('session.beforePrompt', async (payload, next) => next(payload), { id: 'c-late:leak' });
        } catch {
          ctx.scopedDb.set('hookRejected', true);
        }
        try {
          ctx.harness.registerProvider({ id: 'leaked-late' });
        } catch {
          ctx.scopedDb.set('providerRejected', true);
        }
        ctx.scopedDb.set('lateProviders', ctx.harness.providers.length);
      }
    `,
    ['hooks:core', 'harness:provider'],
  );
  await writePlugin(
    root,
    'z-observer',
    `
      export function onStart(ctx) {
        ctx.scopedDb.set('providerCount', ctx.harness.providers.length);
      }
    `,
    [],
  );

  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    pluginHookTimeoutMs: 50,
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: [{ type: 'workspace', dir: root } satisfies PluginSource],
  });
  t.after(() => server.close());

  const throwPlugin = server.plugins.manager.get('a-throw');
  const hangPlugin = server.plugins.manager.get('b-hang');
  const observer = server.plugins.manager.get('z-observer');
  assert.equal(throwPlugin.status, 'error');
  assert.match(throwPlugin.lastError ?? '', /boom/);
  assert.equal(hangPlugin.status, 'error');
  assert.match(hangPlugin.lastError ?? '', /timed out after 50ms/);
  assert.equal(observer.status, 'active', 'later plugins still boot normally');

  assert.equal(server.plugins.hooks.size(), 0, 'no hooks from failed plugins remain registered');
  assert.equal(
    server.plugins.scopedDb('z-observer').get('providerCount', undefined, v.number()),
    0,
    'no harness providers from failed plugins remain registered',
  );

  await waitFor(
    () => server.plugins.scopedDb('c-late').get('lateProviders', undefined, v.number()) !== undefined,
  );
  const lateDb = server.plugins.scopedDb('c-late');
  assert.equal(lateDb.get('hookRejected', undefined, v.boolean()), true, 'late hook registration is refused');
  assert.equal(
    lateDb.get('providerRejected', undefined, v.boolean()),
    true,
    'late provider registration is refused',
  );
  assert.equal(
    lateDb.get('lateProviders', undefined, v.number()),
    0,
    'late registration never reaches providers',
  );
  assert.equal(server.plugins.hooks.size(), 0, 'late hook did not leak');

  const logs = (await (await fetch(`${server.url}/api/logs?source=web`)).json()) as {
    entries: Array<{ message: string; data?: Record<string, unknown> }>;
  };
  assert.ok(
    logs.entries.some(
      (entry) =>
        entry.message.includes(`plugin 'b-hang' onStart quarantined`) &&
        entry.data?.['reason'] === 'PluginBootTimeoutError',
    ),
    'quarantine carries the typed failure reason',
  );
});
