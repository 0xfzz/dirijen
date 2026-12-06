/**
 * Server-facing re-export of the shared settings validator. The implementation
 * lives in `shared/` so both the kernel and the plugin lifecycle use one copy.
 */

export type { SettingsValidation } from '../shared/plugin-settings.ts';
export { validatePluginSettings } from '../shared/plugin-settings.ts';
