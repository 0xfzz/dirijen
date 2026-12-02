/**
 * Adapter discovery, capability probing, model listing, native import listing,
 * and interactive login routes.
 */

import * as v from 'valibot';
import { decorateAdapterInfo } from '../client-state.ts';
import { parseQuery, type WireModule } from '../router.ts';

const modelsQuerySchema = v.object({
  refresh: v.optional(v.string()),
});

const nativeQuerySchema = v.object({
  cwd: v.optional(v.string()),
});

export const adapterRoutes: WireModule = {
  name: 'adapters',
  register(app, { dirijen }) {
    app.get('/api/adapters', async (c) => {
      const list = (await dirijen.adapters.list()).map((info) => decorateAdapterInfo(info));
      return c.json(list);
    });

    app.get('/api/adapters/:id', async (c) => {
      const info = await dirijen.adapters.get(c.req.param('id'));
      return c.json(decorateAdapterInfo(info));
    });

    app.get('/api/adapters/:id/models', async (c) => {
      const q = parseQuery(c, modelsQuerySchema);
      const refresh = q.refresh === '1' || q.refresh === 'true';
      return c.json(await dirijen.adapters.models(c.req.param('id'), { refresh }));
    });

    app.get('/api/adapters/:id/native', async (c) => {
      const q = parseQuery(c, nativeQuerySchema);
      return c.json(await dirijen.adapters.listNative(c.req.param('id'), q.cwd ? { cwd: q.cwd } : {}));
    });

    app.post('/api/adapters/:id/login', async (c) => c.json(await dirijen.adapters.login(c.req.param('id'))));
  },
};
