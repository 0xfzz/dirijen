import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { AquariumBackdrop } from './aquarium-backdrop.tsx';
import { AquariumStoreProvider } from './aquarium-context.ts';
import { createAquariumStore } from './aquarium-store.ts';
import {
  FEED_COMMAND_ID,
  PLUGIN_ID,
  readComposerBackdropContext,
  resolveAquariumSettings,
} from './shared.ts';

export function activate(sdk: ClientPluginSdk): () => void {
  const store = createAquariumStore();
  store.attachStorage(
    {
      getSync: (key: string) => sdk.storage.getSync(key, 'local'),
      set: (key: string, value: unknown) => sdk.storage.set(key, value, 'local'),
    },
    resolveAquariumSettings(sdk.settings.get()),
  );

  const disposeSlot = sdk.ui.registerSlotItem({
    slotId: 'composer.backdrop',
    id: `${PLUGIN_ID}:backdrop`,
    pluginId: PLUGIN_ID,
    order: 10,
    when: (raw) => {
      const ctx = readComposerBackdropContext(raw);
      return Boolean(ctx.sessionId ?? ctx.session?.id);
    },
    render: (raw) => (
      <AquariumStoreProvider value={store}>
        <AquariumBackdrop context={raw} />
      </AquariumStoreProvider>
    ),
  });

  const disposeCommand = sdk.commands.register({
    id: FEED_COMMAND_ID,
    title: 'Feed aquarium',
    category: 'Composer',
    handler: (ctx) => {
      store.triggerFeed(ctx.scope.sessionId);
    },
  });

  const disposeAction = sdk.actions.contribute({
    id: `${PLUGIN_ID}:add-menu-feed`,
    location: 'composer.addMenu',
    commandId: FEED_COMMAND_ID,
    group: 'plugin',
    order: 95,
  });

  return () => {
    disposeAction();
    disposeCommand();
    disposeSlot();
    store.dispose();
  };
}

export default { activate };
