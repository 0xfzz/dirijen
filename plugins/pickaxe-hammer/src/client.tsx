import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { PickaxeHammerOverlay } from './pickaxe-hammer-overlay.tsx';
import { PLUGIN_ID, readTranscriptSlotContext } from './shared.ts';

export function activate(sdk: ClientPluginSdk): () => void {
  const disposeSlot = sdk.ui.registerSlotItem({
    slotId: 'transcript.above',
    id: `${PLUGIN_ID}:overlay`,
    pluginId: PLUGIN_ID,
    order: 5,
    when: (raw) => Boolean(readTranscriptSlotContext(raw).session?.id),
    render: (raw) => <PickaxeHammerOverlay context={raw} />,
  });

  return () => {
    disposeSlot();
  };
}

export default { activate };
