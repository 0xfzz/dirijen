import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { Badge } from '@dirijen/web-sdk/ui';

export function activate(sdk: ClientPluginSdk) {
  const disposeTranslator = sdk.display.registerTranslator<{ value?: number }>({
    id: 'example-stats:payload',
    pluginId: 'example-stats',
    priority: 100,
    domains: ['plugin.example-stats'],
    translate: (input) => ({
      id: input.id,
      sourcePluginId: 'example-stats',
      title: 'Example Stats',
      body: {
        type: 'facts',
        items: [{ label: 'value', value: String(input.payload?.value ?? 0) }],
      },
    }),
  });

  const disposeSlot = sdk.ui.registerSlotItem({
    slotId: 'composer.actions.right',
    id: 'example-stats:badge',
    pluginId: 'example-stats',
    order: 10,
    when: (ctx) => {
      const record = typeof ctx === 'object' && ctx !== null ? (ctx as { showStats?: boolean }) : null;
      return record?.showStats === true;
    },
    render: () => <Badge variant="secondary">Stats ready</Badge>,
  });

  return () => {
    disposeTranslator();
    disposeSlot();
  };
}

export default { activate };
