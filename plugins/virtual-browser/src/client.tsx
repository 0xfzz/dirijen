import { registerAnnotationReferenceUi, registerPendingAnnotationResolver } from '@dirijen/plugin-annotation';
import { type ClientPluginSdk, registerLauncherSurface } from '@dirijen/web-sdk/client';
import { Browser } from '@phosphor-icons/react';
import { buildBrowserAnnotationReference } from './annotation/types.ts';
import { BrowserView, openVirtualBrowserPage } from './browser-view.tsx';
import { COMMAND_OPEN_ID, PAGE_PATH, PLUGIN_ID } from './shared.ts';

export function activate(sdk: ClientPluginSdk): () => void {
  const disposeReference = registerAnnotationReferenceUi(sdk);
  const disposeDescriptor = registerPendingAnnotationResolver(
    sdk,
    PLUGIN_ID,
    buildBrowserAnnotationReference,
  );
  const disposeLauncher = registerLauncherSurface(sdk, {
    page: {
      id: PLUGIN_ID,
      path: PAGE_PATH,
      title: 'Virtual Browser',
      render: ({ onBack }) => <BrowserView variant="page" autoOpen onBack={onBack} />,
    },
    panel: {
      id: `${PLUGIN_ID}:panel`,
      title: 'Browser',
      description:
        'The host\u2019s headless Chromium — browse this machine\u2019s localhost from inside Dirijen.',
      wide: true,
      order: 90,
      renderIcon: (size) => <Browser size={size} aria-hidden="true" />,
      renderBody: (ctx) => (
        <BrowserView variant="panel" active={ctx.open} onOpenFullPage={openVirtualBrowserPage} />
      ),
    },
    command: {
      id: COMMAND_OPEN_ID,
      title: 'Open virtual browser',
      category: 'Browser',
      handler: () => {
        openVirtualBrowserPage();
      },
    },
    keybinding: {
      commandId: COMMAND_OPEN_ID,
      key: 'mod+shift+b',
      allowInInput: false,
    },
    action: {
      id: `${PLUGIN_ID}:open-page`,
      location: 'sidebar.footer.menu',
      commandId: COMMAND_OPEN_ID,
      label: 'Virtual browser',
      icon: <Browser size={16} aria-hidden="true" />,
      group: 'plugin',
      order: 90,
    },
  });
  return () => {
    disposeReference();
    disposeDescriptor();
    disposeLauncher();
  };
}

export default { activate };
