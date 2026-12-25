import { useEffect, useRef, useState } from 'react';

/**
 * Pure auto-collapse predicate shared by Plugins and Harnesses install drawers:
 * after an in-flight install finishes successfully it clears the path and error,
 * at which point the drawer closes itself.
 */
export function shouldAutoCollapseInstallPanel(
  wasInstalling: boolean,
  installing: boolean,
  installPath: string,
  error: string | null,
): boolean {
  return wasInstalling && !installing && installPath === '' && error === null;
}

export interface InstallDrawerOptions {
  readonly installing: boolean;
  readonly installPath: string;
  readonly error: string | null;
  readonly preview: unknown | null;
  readonly installError?: string | null | undefined;
  /** Whether the drawer stays visible for path validation errors (plugins). */
  readonly showOnInstallError?: boolean | undefined;
  /** Cleanup when the user dismisses the drawer (reset install state). */
  readonly onClose: () => void;
}

/**
 * One owner for an install drawer's open state and post-install auto-collapse,
 * shared by the Plugins and Harnesses manager pages.
 */
export function useInstallDrawer({
  installing,
  installPath,
  error,
  preview,
  installError = null,
  showOnInstallError = false,
  onClose,
}: InstallDrawerOptions) {
  const [installOpen, setInstallOpen] = useState(false);
  const wasInstalling = useRef(false);

  useEffect(() => {
    if (shouldAutoCollapseInstallPanel(wasInstalling.current, installing, installPath, error)) {
      setInstallOpen(false);
    }
    wasInstalling.current = installing;
  }, [error, installPath, installing]);

  const showInstallPanel = installOpen || preview !== null || (showOnInstallError && installError !== null);

  const openInstall = (): void => setInstallOpen(true);
  const closeInstall = (): void => {
    setInstallOpen(false);
    onClose();
  };
  const toggleInstall = (): void => {
    if (showInstallPanel) closeInstall();
    else openInstall();
  };

  return { installOpen, showInstallPanel, openInstall, closeInstall, toggleInstall };
}
