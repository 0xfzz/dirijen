import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { type ComposerSlotContext, openQuickPromptManager, QuickPromptBar } from './quick-prompt-bar.tsx';
import { PLUGIN_ID } from './shared.ts';

function readComposerContext(raw: unknown): ComposerSlotContext {
  return typeof raw === 'object' && raw !== null ? (raw as ComposerSlotContext) : {};
}

export function activate(sdk: ClientPluginSdk): () => void {
  const disposeSlot = sdk.ui.registerSlotItem({
    slotId: 'composer.tray',
    id: `${PLUGIN_ID}:bar`,
    pluginId: PLUGIN_ID,
    order: 10,
    when: (raw) => {
      const ctx = readComposerContext(raw);
      return Boolean(ctx.sessionId ?? ctx.session?.id ?? ctx.surface === 'onboarding');
    },
    render: (raw) => <QuickPromptBar context={readComposerContext(raw)} />,
  });

  const disposeCommand = sdk.commands.register({
    id: `${PLUGIN_ID}.manage`,
    title: 'Manage quick prompts…',
    category: 'Composer',
    // Not gated on a session id: an onboarding composer has one bar and no session,
    // and the bar only opens the dialog when the target matches its own scope.
    handler: (ctx) => {
      openQuickPromptManager(ctx.scope.sessionId);
    },
  });

  const disposeAction = sdk.actions.contribute({
    id: `${PLUGIN_ID}:add-menu-manage`,
    location: 'composer.addMenu',
    commandId: `${PLUGIN_ID}.manage`,
    group: 'plugin',
    order: 90,
  });

  return () => {
    disposeAction();
    disposeCommand();
    disposeSlot();
  };
}

export default { activate };
