import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { AquariumBackdrop } from './aquarium-backdrop.tsx';
import { attachAquariumStorage, flushAquariumSnapshot } from './aquarium-store.ts';
import { FEED_COMMAND_ID, PLUGIN_ID, readComposerBackdropContext, triggerAquariumFeed } from './shared.ts';

export function activate(sdk: ClientPluginSdk): () => void {
  attachAquariumStorage({
    getSync: <T = unknown>(key: string) => sdk.storage.getSync<T>(key, 'local'),
    set: (key: string, value: unknown) => sdk.storage.set(key, value, 'local'),
  });

  const disposeSlot = sdk.ui.registerSlotItem({
    slotId: 'composer.backdrop',
    id: `${PLUGIN_ID}:backdrop`,
    pluginId: PLUGIN_ID,
    order: 10,
    when: (raw) => {
      const ctx = readComposerBackdropContext(raw);
      return Boolean(ctx.sessionId ?? ctx.session?.id);
    },
    render: (raw) => <AquariumBackdrop context={raw} />,
  });

  const disposeCommand = sdk.commands.register({
    id: FEED_COMMAND_ID,
    title: 'Feed aquarium',
    category: 'Composer',
    handler: (ctx) => {
      triggerAquariumFeed(ctx.scope.sessionId);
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
    flushAquariumSnapshot();
    attachAquariumStorage(null);
    disposeAction();
    disposeCommand();
    disposeSlot();
  };
}

export default { activate };
