import type { ClientPluginSdk, CrewWorldBackdropContext, CrewWorldSpec } from '@dirijen/web-sdk/client';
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
    flushAquariumSnapshot();
    attachAquariumStorage(null);
    disposeCrewWorld();
    disposeAction();
    disposeCommand();
    disposeSlot();
  };
}

export default { activate };
