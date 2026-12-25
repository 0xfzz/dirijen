/**
 * Top-level, cross-workspace Pane CRUD routes (`GET/POST /api/panes`,
 * `GET/PATCH/DELETE /api/panes/:id`).
 */

import { MAX_WORKSPACE_PANE_SESSIONS } from '@dirijen/web-sdk';
import * as v from 'valibot';
import { parseJsonBody, type WireModule } from '../router.ts';
import { paneSettingsInputSchema, trimmedNonEmptyString } from '../schema-primitives.ts';
import { toWorkspacePaneSettings } from '../state/pane-service.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';

const createPaneSchema = v.object({
  id: v.optional(trimmedNonEmptyString),
  name: trimmedNonEmptyString,
  sessionIds: v.optional(v.pipe(v.array(v.string()), v.maxLength(MAX_WORKSPACE_PANE_SESSIONS))),
  settings: v.optional(paneSettingsInputSchema),
});

const updatePaneSchema = v.object({
  name: v.optional(trimmedNonEmptyString),
  sessionIds: v.optional(v.pipe(v.array(v.string()), v.maxLength(MAX_WORKSPACE_PANE_SESSIONS))),
  settings: v.optional(paneSettingsInputSchema),
});

export const paneRoutes: WireModule = {
  name: 'panes',
  register(app, { clientState, hooks }) {
    app.get('/api/panes', (c) => c.json(clientState.listPanes()));

    app.get('/api/panes/:id', (c) => c.json(clientState.getPane(c.req.param('id'))));

    app.post('/api/panes', async (c) => {
      const body = await parseJsonBody(c, createPaneSchema);
      const createSettings = toWorkspacePaneSettings(body.settings);
      const createBody = {
        ...(body.id !== undefined ? { id: body.id } : {}),
        name: body.name,
        ...(body.sessionIds !== undefined ? { sessionIds: body.sessionIds } : {}),
        ...(createSettings !== undefined ? { settings: createSettings } : {}),
      };
      const beforeCreate = await runBeforeHook(
        hooks,
        'pane.beforeCreate',
        { body: createBody },
        { status: 400, code: 'INVALID_BODY', reason: 'pane creation rejected by plugin hook' },
      );
      const created = await clientState.createPane(beforeCreate.body);
      const { pane } = await runAfterHook(hooks, 'pane.afterCreate', { pane: created });
      return c.json(pane, 201);
    });

    app.patch('/api/panes/:id', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, updatePaneSchema);
      const patchSettings = toWorkspacePaneSettings(body.settings);
      const patchBody = {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.sessionIds !== undefined ? { sessionIds: body.sessionIds } : {}),
        ...(patchSettings !== undefined ? { settings: patchSettings } : {}),
      };
      const beforeUpdate = await runBeforeHook(
        hooks,
        'pane.beforeUpdate',
        { paneId: id, body: patchBody },
        { status: 400, code: 'INVALID_BODY', reason: 'pane update rejected by plugin hook' },
      );
      const updated = await clientState.updatePane(id, beforeUpdate.body);
      const { pane } = await runAfterHook(hooks, 'pane.afterUpdate', { pane: updated });
      return c.json(pane, 200);
    });

    app.delete('/api/panes/:id', async (c) => {
      const id = c.req.param('id');
      await runBeforeHook(
        hooks,
        'pane.beforeDelete',
        { paneId: id },
        { status: 409, code: 'INVALID_STATE', reason: 'pane deletion blocked by plugin hook' },
      );
      await clientState.deletePane(id);
      await runAfterHook(hooks, 'pane.afterDelete', { paneId: id });
      return c.body(null, 204);
    });
  },
};
