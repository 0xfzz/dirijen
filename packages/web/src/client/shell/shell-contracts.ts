/**
 * Public shell props and lazily-loaded shell dialogs.
 */
import { lazy } from 'react';
import type { Route } from '../router/route.ts';
import type { SettingsSectionId } from '../settings/settings-dialog.tsx';

export interface ShellProps {
  /** Current location: `/session/<id>`, `/pane/<id>`, or home. */
  route: Route;
  onSelect: (sessionId: string | null) => void;
  onOpenPlugins?: (() => void) | undefined;
  onOpenGallery?: (() => void) | undefined;
  onLogout?: (() => void) | undefined;
  /** Opens Settings on the requested section, used by `/plugins` deep links. */
  initialSettingsTab?: SettingsSectionId | undefined;
  onCloseSettings?: (() => void) | undefined;
}

export const LazyShellDialogs = lazy(() =>
  import('../shell-dialogs.tsx').then((mod) => ({ default: mod.ShellDialogs })),
);
