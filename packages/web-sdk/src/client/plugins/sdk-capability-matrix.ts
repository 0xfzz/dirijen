/**
 * Declarative capability matrix for the client plugin SDK.
 *
 * Every gated contribution names the capability alternatives it requires. The
 * SDK gate is the single interpreter for grants, withheld no-op behavior, and
 * denial diagnostics, so adding a namespace never re-implements gating rules.
 */

import { hasGrantedCapability, type PluginCapability } from '../../plugins/manifest.ts';
import type { PluginCapabilityDenial } from './sdk-types.ts';

export const SDK_FEATURE_CAPABILITIES = {
  'display.registerTranslator': ['display:translate'],
  'display.registerNodeRenderer': ['display:translate'],
  'ui.registerComponentOverride': ['ui:override'],
  'ui.registerSlotItem': ['ui:slots'],
  'ui.panel': ['ui:slots'],
  'actions.contribute': ['ui:slots'],
  'scopes.provide': ['ui:slots', 'ui:contribute', 'commands:register'],
  'commands.register': ['commands:register'],
  'commands.intercept': ['commands:register'],
  'keybindings.register': ['commands:register'],
  'composer.interceptSubmit': ['composer:providers'],
  'composer.loadPrompt': ['composer:providers'],
  'composer.attachArtifact': ['composer:providers'],
  'composer.registerArtifactResolver': ['composer:providers'],
  'thread.addEventFolder': ['display:translate'],
  'sessions.extendFilter': ['ui:slots'],
  'sessions.extendSort': ['ui:slots'],
  'transcript.registerChangeExtractor': ['display:translate'],
  'transcript.registerToolRenderer': ['display:translate', 'ui:contribute'],
  'theme.registerTheme': ['theme:register'],
  'theme.injectCssLayer': ['theme:register'],
  'panes.registerTemplate': ['ui:slots', 'ui:override'],
  'pages.register': ['ui:pages', 'ui:slots'],
  'extensions.contribute': [],
  'storage.remote': ['storage:kv'],
} as const satisfies Record<string, readonly PluginCapability[]>;

export type SdkFeature = keyof typeof SDK_FEATURE_CAPABILITIES;

export interface SdkGate {
  readonly pluginId: string;
  /** Shared no-op disposer returned by every denied registration. */
  readonly withheld: () => void;
  allowsCapability(capability: PluginCapability): boolean;
  allowsAny(capabilities: readonly PluginCapability[]): boolean;
  allowsFeature(feature: SdkFeature): boolean;
  /** Check a feature; records/emits a denial when the grant is missing. */
  requireFeature(feature: SdkFeature): boolean;
  /** Check an explicit requirement list (e.g. an extension point's capability). */
  requireCapabilities(feature: string, capabilities: readonly PluginCapability[]): boolean;
  /** Record a structural refusal (such as an unknown extension point). */
  deny(
    feature: string,
    reason: PluginCapabilityDenial['reason'],
    requiredCapabilities: readonly PluginCapability[],
  ): void;
  denials(): readonly PluginCapabilityDenial[];
}

export function createSdkGate(options: {
  readonly pluginId: string;
  readonly grantedCapabilities: ReadonlySet<PluginCapability> | undefined;
  readonly onCapabilityDenied?: ((denial: PluginCapabilityDenial) => void) | undefined;
}): SdkGate {
  const denials: PluginCapabilityDenial[] = [];
  const withheld = (): void => {};
  const allowsAny = (capabilities: readonly PluginCapability[]): boolean =>
    options.grantedCapabilities === undefined ||
    capabilities.some((capability) => hasGrantedCapability(options.grantedCapabilities ?? [], capability));
  const record = (
    feature: string,
    reason: PluginCapabilityDenial['reason'],
    requiredCapabilities: readonly PluginCapability[],
  ): void => {
    const denial: PluginCapabilityDenial = {
      pluginId: options.pluginId,
      feature,
      requiredCapabilities,
      reason,
    };
    denials.push(denial);
    options.onCapabilityDenied?.(denial);
  };
  const requireCapabilities = (feature: string, capabilities: readonly PluginCapability[]): boolean => {
    if (allowsAny(capabilities)) return true;
    record(feature, 'missing_capability', capabilities);
    return false;
  };
  const requireFeature = (feature: SdkFeature): boolean => {
    const required = SDK_FEATURE_CAPABILITIES[feature];
    if (required.length === 0) return allowsAny([]);
    return requireCapabilities(feature, required);
  };
  return {
    pluginId: options.pluginId,
    withheld,
    allowsCapability: (capability) => allowsAny([capability]),
    allowsAny,
    allowsFeature: (feature) => allowsAny(SDK_FEATURE_CAPABILITIES[feature]),
    requireFeature,
    requireCapabilities,
    deny(feature, reason, requiredCapabilities) {
      record(feature, reason, requiredCapabilities);
    },
    denials: () => [...denials],
  };
}
