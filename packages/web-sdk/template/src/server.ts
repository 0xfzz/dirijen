import type { PluginServerContext } from '@dirijen/web-sdk/server';

export async function onLoad(ctx: PluginServerContext) {
  // Scoped KV is available to every plugin. Custom tables and schema
  // migrations require the privileged `db:own-tables` capability and an
  // explicit grant, so the starter keeps to scoped KV only.
  if (ctx.scopedDb.get('initialized') === undefined) {
    ctx.scopedDb.set('initialized', true);
  }
}

export async function onStart(_ctx: PluginServerContext) {}

export async function onStop() {}

export default { onLoad, onStart, onStop };
