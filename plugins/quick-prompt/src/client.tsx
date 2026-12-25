import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { QuickPromptBar, QuickPromptManagerProvider } from './quick-prompt-bar.tsx';
import { QuickPromptManagerChannel } from './quick-prompt-channel.ts';
import { PLUGIN_ID, readComposerSlotContext } from './shared.ts';

export function activate(sdk: ClientPluginSdk): () => void {
  const managerChannel = new QuickPromptManagerChannel();
  const disposeSlot = sdk.ui.registerSlotItem({
    slotId: 'composer.tray',
    id: `${PLUGIN_ID}:bar`,
    pluginId: PLUGIN_ID,
    order: 10,
    when: (raw) => {
      const ctx = readComposerSlotContext(raw);
      return Boolean(ctx.sessionId ?? ctx.session?.id ?? ctx.surface === 'onboarding');
    },
    render: (raw) => (
      <QuickPromptManagerProvider channel={managerChannel}>
        <QuickPromptBar context={readComposerSlotContext(raw)} />
      </QuickPromptManagerProvider>
    ),
  });

  const disposeCommand = sdk.commands.register({
    id: `${PLUGIN_ID}.manage`,
    title: 'Manage quick prompts…',
    category: 'Composer',
    // Not gated on a session id: an onboarding composer has one bar and no session,
    // and the bar only opens the dialog when the target matches its own scope.
    handler: (ctx) => {
      managerChannel.open(ctx.scope.sessionId);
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
    managerChannel.clear();
    disposeAction();
    disposeCommand();
    disposeSlot();
  };
}

export default { activate };
