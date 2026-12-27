import { createContext, type ReactNode, useContext } from 'react';

/**
 * What a settings section may need from the dialog that hosts it.
 *
 * Sections are registered on `settingsSectionExtensionPoint` (built-ins included),
 * so a pane cannot receive the dialog's callbacks through direct props. This
 * context supplies them without threading 5 props through every pane.
 */
import type { SettingsSectionId } from '../lib/settings-sections.ts';

export interface SettingsHostValue {
  readonly sessionId?: string | undefined;
  readonly onClose: () => void;
  readonly openSettings: (section: SettingsSectionId) => void;
  readonly onLogout?: (() => void) | undefined;
  readonly onOpenGallery?: (() => void) | undefined;
}

const SettingsHostContext = createContext<SettingsHostValue | null>(null);

export function SettingsHostProvider({
  value,
  children,
}: {
  readonly value: SettingsHostValue;
  readonly children?: ReactNode;
}) {
  return <SettingsHostContext.Provider value={value}>{children}</SettingsHostContext.Provider>;
}

/** Read the hosting dialog's callbacks. Sections are always rendered inside one. */
export function useSettingsHost(): SettingsHostValue {
  const value = useContext(SettingsHostContext);
  if (value === null) {
    throw new Error('settings section rendered outside <SettingsHostProvider>');
  }
  return value;
}
