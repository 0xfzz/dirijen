import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { configureQuickPromptHost } from './host.ts';
import { type ComposerSlotContext, QuickPromptBar } from './quick-prompt-bar.tsx';
import { PLUGIN_ID } from './shared.ts';

function readComposerContext(raw: unknown): ComposerSlotContext {
  return typeof raw === 'object' && raw !== null ? (raw as ComposerSlotContext) : {};
}

export function activate(sdk: ClientPluginSdk): () => void {
  const disposeHost = configureQuickPromptHost(sdk);
  const disposeSlot = sdk.ui.registerSlotItem({
    slotId: 'composer.above',
    id: `${PLUGIN_ID}:bar`,
    pluginId: PLUGIN_ID,
    order: 10,
    when: (raw) => {
      const ctx = readComposerContext(raw);
      return Boolean(ctx.sessionId ?? ctx.session?.id);
    },
    render: (raw) => <QuickPromptBar context={readComposerContext(raw)} />,
  });

  return () => {
    disposeSlot();
    disposeHost();
  };
}

export default { activate };
