import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { PickaxeHammerOverlay } from './pickaxe-hammer-overlay.tsx';
import { PLUGIN_ID, readTranscriptSlotContext } from './shared.ts';
import { readSidebarSessionContext, SidebarRowHammer } from './sidebar-hammer.tsx';

export function activate(sdk: ClientPluginSdk): () => void {
  const disposePaneSlot = sdk.ui.registerSlotItem({
    slotId: 'transcript.above',
    id: `${PLUGIN_ID}:overlay`,
    pluginId: PLUGIN_ID,
    order: 5,
    when: (raw) => Boolean(readTranscriptSlotContext(raw).session?.id),
    render: (raw) => <PickaxeHammerOverlay context={raw} />,
  });

  // One row at a time: the host mounts this slot inside every sidebar session row,
  // so the plugin never queries the DOM or portals into host nodes.
  const disposeSidebarSlot = sdk.ui.registerSlotItem({
    slotId: 'sidebar.session.overlay',
    id: `${PLUGIN_ID}:sidebar-row`,
    pluginId: PLUGIN_ID,
    order: 5,
    when: (raw) => Boolean(readSidebarSessionContext(raw).session?.id),
    render: (raw) => <SidebarRowHammer context={readSidebarSessionContext(raw)} />,
  });

  return () => {
    disposePaneSlot();
    disposeSidebarSlot();
  };
}

export default { activate };
