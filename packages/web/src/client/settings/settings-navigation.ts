/**
 * Navigation seam for the unified settings dialog.
 *
 * `openSettings(section)` opens Settings on a built-in or plugin-contributed
 * section through the shell action capability, so callers name a section id
 * constant instead of threading modal state or scattered literals.
 */

import { DEFAULT_SETTINGS_SECTION_ID, type SettingsSectionId } from '../lib/settings-sections.ts';
import { resolveShellActions } from '../lib/shell-actions.ts';

export interface SettingsNavigationTarget {
  openSettingsSection(section: string): void;
}

/**
 * Request that the host open the settings dialog on `section` (General by
 * default). Returns `false` when no host shell capability is mounted.
 */
export function openSettings(
  section: SettingsSectionId = DEFAULT_SETTINGS_SECTION_ID,
  target?: SettingsNavigationTarget,
): boolean {
  const opener = target ?? resolveShellActions();
  if (opener === undefined) return false;
  opener.openSettingsSection(section);
  return true;
}
