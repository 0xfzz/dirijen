/**
 * Top-level, cross-workspace Pane CRUD routes (`GET/POST /api/panes`,
 * `GET/PATCH/DELETE /api/panes/:id`).
 */

import { MAX_WORKSPACE_PANE_SESSIONS } from '@dirijen/web-sdk';
import * as v from 'valibot';
import { HttpError } from '../http.ts';
import { parseJsonBody, type WireModule } from '../router.ts';
import { toWorkspacePaneSettings } from '../state/pane-service.ts';
import { runAfterHook } from './hook-seams.ts';

const paneSettingsSchema = v.object({
  // Open string IDs allow plugin-registered layout templates to round-trip without schema edits.
  template: v.optional(
    v.pipe(
      v.string(),
      v.transform((val) => val.trim()),
      v.minLength(1),
    ),
  ),
  slots: v.optional(v.pipe(v.array(v.nullable(v.string())), v.maxLength(MAX_WORKSPACE_PANE_SESSIONS))),
  sizes: v.optional(v.record(v.string(), v.number())),
  maximizedSessionId: v.optional(v.string()),
});

const createPaneSchema = v.object({
  id: v.optional(
    v.pipe(
      v.string(),
      v.transform((val) => val.trim()),
      v.minLength(1),
    ),
  ),
  name: v.pipe(
    v.string(),
    v.transform((val) => val.trim()),
    v.minLength(1),
  ),
  sessionIds: v.optional(v.pipe(v.array(v.string()), v.maxLength(MAX_WORKSPACE_PANE_SESSIONS))),
  settings: v.optional(paneSettingsSchema),
});

const updatePaneSchema = v.object({
  name: v.optional(
    v.pipe(
      v.string(),
      v.transform((val) => val.trim()),
      v.minLength(1),
    ),
  ),
  sessionIds: v.optional(v.pipe(v.array(v.string()), v.maxLength(MAX_WORKSPACE_PANE_SESSIONS))),
  settings: v.optional(paneSettingsSchema),
});

export const paneRoutes: WireModule = {
  name: 'panes',
  register(app, { clientState, hooks }) {
    app.get('/api/panes', (c) => c.json(clientState.listPanes()));

    app.get('/api/panes/:id', (c) => c.json(clientState.getPane(c.req.param('id'))));

    app.post('/api/panes', async (c) => {
      const body = await parseJsonBody(c, createPaneSchema);
      const createSettings = toWorkspacePaneSettings(body.settings);
      let createBody = {
        ...(body.id !== undefined ? { id: body.id } : {}),
        name: body.name,
        ...(body.sessionIds !== undefined ? { sessionIds: body.sessionIds } : {}),
        ...(createSettings !== undefined ? { settings: createSettings } : {}),
      };
      if (hooks !== undefined) {
        const hooked = (await hooks.run('pane.beforeCreate', { body: createBody })) as {
          body?: typeof createBody;
          cancel?: boolean;
          reason?: string;
        };
        if (hooked?.cancel === true) {
          throw new HttpError(400, 'INVALID_BODY', hooked.reason ?? 'pane creation rejected by plugin hook');
        }
        if (hooked?.body !== undefined) {
          createBody = hooked.body;
        }
      }
      let created = await clientState.createPane(createBody);
      if (hooks !== undefined) {
        const hooked = (await hooks.run('pane.afterCreate', { pane: created })) as {
          pane?: typeof created;
        };
        if (hooked?.pane !== undefined) {
          created = hooked.pane;
        }
      }
      return c.json(created, 201);
    });

    app.patch('/api/panes/:id', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, updatePaneSchema);
      const patchSettings = toWorkspacePaneSettings(body.settings);
      let patchBody = {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.sessionIds !== undefined ? { sessionIds: body.sessionIds } : {}),
        ...(patchSettings !== undefined ? { settings: patchSettings } : {}),
      };
      if (hooks !== undefined) {
        const hooked = (await hooks.run('pane.beforeUpdate', { paneId: id, body: patchBody })) as {
          body?: typeof patchBody;
          cancel?: boolean;
          reason?: string;
        };
        if (hooked?.cancel === true) {
          throw new HttpError(400, 'INVALID_BODY', hooked.reason ?? 'pane update rejected by plugin hook');
        }
        if (hooked?.body !== undefined) {
          patchBody = hooked.body;
        }
      }
      const updated = await clientState.updatePane(id, patchBody);
      const { pane } = await runAfterHook(hooks, 'pane.afterUpdate', { pane: updated });
      return c.json(pane, 200);
    });

    app.delete('/api/panes/:id', async (c) => {
      const id = c.req.param('id');
      if (hooks !== undefined) {
        const hooked = (await hooks.run('pane.beforeDelete', { paneId: id })) as {
          cancel?: boolean;
          reason?: string;
        };
        if (hooked?.cancel === true) {
          throw new HttpError(409, 'INVALID_STATE', hooked.reason ?? 'pane deletion blocked by plugin hook');
        }
      }
      await clientState.deletePane(id);
      await runAfterHook(hooks, 'pane.afterDelete', { paneId: id });
      return c.body(null, 204);
    });
  },
};
