import { registerAnnotationReferenceUi, registerPendingAnnotationResolver } from '@dirijen/plugin-annotation';
import { type ClientPluginSdk, registerLauncherSurface } from '@dirijen/web-sdk/client';
import { AndroidLogo } from '@phosphor-icons/react';
import { AndroidView, openVirtualAndroidPage } from './android-view.tsx';
import { buildAndroidAnnotationReference } from './annotation/types.ts';
import { COMMAND_OPEN_ID, PAGE_PATH, PLUGIN_ID } from './shared.ts';

export function activate(sdk: ClientPluginSdk): () => void {
  const disposeReference = registerAnnotationReferenceUi(sdk);
  const disposeDescriptor = registerPendingAnnotationResolver(
    sdk,
    PLUGIN_ID,
    buildAndroidAnnotationReference,
  );
  const disposeLauncher = registerLauncherSurface(sdk, {
    page: {
      id: PLUGIN_ID,
      path: PAGE_PATH,
      title: 'Android Workbench',
      render: ({ onBack }) => <AndroidView variant="page" onBack={onBack} />,
    },
    panel: {
      id: `${PLUGIN_ID}:panel`,
      title: 'Phone',
      description: 'Mirror and control an authorized Android device from this host through adb + scrcpy.',
      wide: true,
      order: 91,
      renderIcon: (size) => <AndroidLogo size={size} aria-hidden="true" />,
      renderBody: (ctx) => (
        <AndroidView variant="panel" active={ctx.open} onOpenFullPage={openVirtualAndroidPage} />
      ),
    },
    command: {
      id: COMMAND_OPEN_ID,
      title: 'Open virtual Android',
      category: 'Android',
      handler: () => {
        openVirtualAndroidPage();
      },
    },
    keybinding: {
      commandId: COMMAND_OPEN_ID,
      key: 'mod+shift+a',
      allowInInput: false,
    },
    action: {
      id: `${PLUGIN_ID}:open-page`,
      location: 'sidebar.footer.menu',
      commandId: COMMAND_OPEN_ID,
      label: 'Virtual Android',
      icon: <AndroidLogo size={16} aria-hidden="true" />,
      group: 'plugin',
      order: 91,
    },
  });
  return () => {
    disposeReference();
    disposeDescriptor();
    disposeLauncher();
  };
}

export default { activate };
