import type { PluginServerContext } from '@dirijen/web-sdk/server';
import { PLUGIN_ID } from './shared.ts';

export async function onLoad(ctx: PluginServerContext) {
  ctx.scopedDb.migrate(1, (db) => {
    db.exec(
      `CREATE TABLE IF NOT EXISTS "${PLUGIN_ID.replace(/-/g, '_')}_state" (key TEXT PRIMARY KEY, value TEXT);`,
    );
  });
}

export async function onStart(_ctx: PluginServerContext) {}

export async function onStop() {}

export default { onLoad, onStart, onStop };
