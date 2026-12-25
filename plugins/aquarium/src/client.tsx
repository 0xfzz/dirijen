import type { ClientPluginSdk, CrewWorldBackdropContext, CrewWorldSpec } from '@dirijen/web-sdk/client';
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

  const disposeCrewWorld = sdk.extensions.contribute<CrewWorldSpec>('coordination.crewWorld', {
    id: PLUGIN_ID,
    order: 35,
    spec: {
      id: PLUGIN_ID,
      label: 'Aquarium',
      shortLabel: 'Aquarium',
      description: 'Underwater crew stage with buoyant creatures and rising bubbles.',
      className: 'crew-world-aquarium',
      arcStyle: 'paper-plane',
      layoutPreset: 'orbit',
      ambient: true,
      order: 35,
      renderBackdrop: ({ surface, motion }: CrewWorldBackdropContext) => (
        <div
          className="aquarium-crew-backdrop"
          data-surface={surface}
          data-motion={motion}
          aria-hidden="true"
        >
          <span className="aquarium-crew-bubble aquarium-crew-bubble-1" />
          <span className="aquarium-crew-bubble aquarium-crew-bubble-2" />
          <span className="aquarium-crew-bubble aquarium-crew-bubble-3" />
          <span className="aquarium-crew-bubble aquarium-crew-bubble-4" />
          <span className="aquarium-crew-bubble aquarium-crew-bubble-5" />
          <span className="aquarium-crew-seaweed aquarium-crew-seaweed-1" />
          <span className="aquarium-crew-seaweed aquarium-crew-seaweed-2" />
        </div>
      ),
    },
  });

  return () => {
    disposeCrewWorld();
    disposeAction();
    disposeCommand();
    disposeSlot();
    store.dispose();
  };
}

export default { activate };
