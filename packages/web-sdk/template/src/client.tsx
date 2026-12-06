import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { PLUGIN_DISPLAY_NAME, PLUGIN_ID } from './shared.ts';

export function activate(sdk: ClientPluginSdk) {
  return sdk.display.registerTranslator({
    id: `${PLUGIN_ID}:default`,
    pluginId: PLUGIN_ID,
    priority: 100,
    domains: [`plugin.${PLUGIN_ID}`],
    translate: (input) => ({
      id: input.id,
      sourcePluginId: PLUGIN_ID,
      title: PLUGIN_DISPLAY_NAME,
      body: { type: 'text', text: JSON.stringify(input.payload ?? null) },
    }),
  });
}

export default { activate };
