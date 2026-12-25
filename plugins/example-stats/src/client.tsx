import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { Badge } from '@dirijen/web-sdk/ui';
import { PLUGIN_ID, readExampleStatsSlotContext } from './shared.ts';

export function activate(sdk: ClientPluginSdk) {
  const disposeTranslator = sdk.display.registerTranslator<{ value?: number }>({
    id: `${PLUGIN_ID}:payload`,
    pluginId: PLUGIN_ID,
    priority: 100,
    domains: [`plugin.${PLUGIN_ID}`],
    translate: (input) => ({
      id: input.id,
      sourcePluginId: PLUGIN_ID,
      title: 'Example Stats',
      body: {
        type: 'facts',
        items: [{ label: 'value', value: String(input.payload?.value ?? 0) }],
      },
    }),
  });

  const disposeSlot = sdk.ui.registerSlotItem({
    slotId: 'composer.actions.right',
    id: `${PLUGIN_ID}:badge`,
    pluginId: PLUGIN_ID,
    order: 10,
    when: (ctx) => readExampleStatsSlotContext(ctx).showStats === true,
    render: () => <Badge variant="secondary">Stats ready</Badge>,
  });

  return () => {
    disposeTranslator();
    disposeSlot();
  };
}

export default { activate };
