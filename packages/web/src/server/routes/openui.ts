/**
 * Host-persisted OpenUI feature toggle routes (`GET/PUT /api/settings/openui`).
 *
 * Updates persist in `web_settings` (`openui_config`) and broadcast
 * `openui.config.updated` over the live SSE plugin event channel so open tabs
 * flip immediately without a reload.
 */

import { parseJsonBody, type WireModule } from '../router.ts';
import { openUiConfigSchema } from '../state/openui-config.ts';

export const OPENUI_CONFIG_EVENT_TYPE = 'openui.config.updated';

export const openUiRoutes: WireModule = {
  name: 'openui',
  register(app, { clientState, pluginEvents }) {
    app.get('/api/settings/openui', (c) => {
      return c.json(clientState.getOpenUiConfig(), 200);
    });

    app.put('/api/settings/openui', async (c) => {
      const body = await parseJsonBody(c, openUiConfigSchema);
      const saved = await clientState.setOpenUiConfig(body);
      pluginEvents?.publish('host', OPENUI_CONFIG_EVENT_TYPE, saved);
      return c.json(saved, 200);
    });
  },
};
