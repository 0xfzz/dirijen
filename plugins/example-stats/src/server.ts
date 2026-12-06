import type { PluginServerContext } from '@dirijen/web-sdk/server';

export function onLoad(ctx: PluginServerContext) {
  ctx.scopedDb.migrate(1, (db) => {
    db.exec('CREATE TABLE IF NOT EXISTS example_stats (id INTEGER PRIMARY KEY);');
  });
}

export function onStart(ctx: PluginServerContext) {
  ctx.hooks.use('session.beforePrompt', async (payload, next) => next(payload), {
    id: 'example-stats:beforePrompt',
    priority: 1,
  });
}

export function onStop() {}

export default { onLoad, onStart, onStop };
