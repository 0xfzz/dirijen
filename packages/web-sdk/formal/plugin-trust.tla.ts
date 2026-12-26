/**
 * DIRECT — exercises `packages/web-sdk/src/plugins/trust.ts`
 * (`isTrustedSource`, `grantedCapabilities`) with the layer/source/capability
 * vocabularies from `packages/web-sdk/src/plugins/manifest.ts`.
 *
 * State: `layer` (5 layers), `source` (5 source types), `declared` and
 * `persisted` capability presets, `granted` result list, `trusted` result, and
 * `evaluated` flag.
 * Actions: choose layer/source/declared/persisted, evaluate.
 * Bounds: 5 layers x 5 sources x 6 declared presets x 6 persisted modes;
 * capability presets hold at most 2 capabilities (agent and host presets
 * exercise non-privileged agent:tools and host port caps).
 * Properties: trust comes only from trusted layers (kernel/builtin) or trusted
 * sources (rank <= workspace); trusted subjects keep every effective grant;
 * untrusted subjects lose every privileged capability; persisted grants
 * override the manifest but are re-filtered on boot; result is always a subset
 * of the effective declaration.
 * Exclusions: manifest parsing, lifecycle persistence, kernel injection.
 */
import type { PluginCapability, PluginLayer, PluginSourceType } from '../src/plugins/manifest.ts';
import { grantedCapabilities, isTrustedSource } from '../src/plugins/trust.ts';

type CapPreset = 'none' | 'public' | 'privileged' | 'mixed' | 'host' | 'agent';
type PersistedMode = 'none' | 'empty' | 'public' | 'privileged' | 'host' | 'agent';

const PUBLIC_CAP: PluginCapability = 'ui:contribute';
const PRIVILEGED_CAP: PluginCapability = 'wire:override';
const AGENT_TOOL_CAP: PluginCapability = 'agent:tools';

const capabilitiesOf = (preset: CapPreset): PluginCapability[] => {
  if (preset === 'public') return [PUBLIC_CAP];
  if (preset === 'privileged') return [PRIVILEGED_CAP];
  if (preset === 'mixed') return ['hooks:core', PUBLIC_CAP];
  if (preset === 'host') return ['host:fs', PUBLIC_CAP];
  if (preset === 'agent') return [AGENT_TOOL_CAP, PUBLIC_CAP];
  return [];
};

const persistedCapabilities = (mode: PersistedMode): PluginCapability[] | null => {
  if (mode === 'empty') return [];
  if (mode === 'public') return [PUBLIC_CAP];
  if (mode === 'privileged') return [PRIVILEGED_CAP];
  if (mode === 'host') return ['host:process'];
  if (mode === 'agent') return [AGENT_TOOL_CAP];
  return null;
};

const TRUSTED_LAYERS: readonly PluginLayer[] = ['kernel', 'builtin'];
const TRUSTED_SOURCES: readonly PluginSourceType[] = ['builtin', 'cli', 'workspace'];
const PRIVILEGED: readonly PluginCapability[] = [
  'hooks:core',
  'wire:override',
  'harness:provider',
  'db:own-tables',
  'host:process',
  'host:fs',
  'host:net',
];

let layer: PluginLayer = 'user';
let source: PluginSourceType = 'user';
let declared: CapPreset = 'none';
let persisted: PersistedMode = 'none';
let granted: PluginCapability[] = [];
let trusted = false;
let evaluated = false;

const sameCaps = (a: readonly PluginCapability[], b: readonly PluginCapability[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const expectedSourceTrusted = (): boolean => TRUSTED_SOURCES.includes(source);

const expectedTrusted = (): boolean => TRUSTED_LAYERS.includes(layer) || expectedSourceTrusted();

const effectiveCaps = (): PluginCapability[] => {
  const persistedCaps = persistedCapabilities(persisted);
  return persistedCaps === null ? capabilitiesOf(declared) : persistedCaps;
};

const expectedGranted = (): PluginCapability[] => {
  const caps = effectiveCaps();
  if (expectedTrusted()) return caps;
  return caps.filter((cap) => !PRIVILEGED.includes(cap));
};

export const chooseLayer = (next: PluginLayer) => {
  layer = next;
  evaluated = false;
};

export const chooseSource = (next: PluginSourceType) => {
  source = next;
  evaluated = false;
};

export const chooseDeclared = (next: CapPreset) => {
  declared = next;
  evaluated = false;
};

export const choosePersisted = (next: PersistedMode) => {
  persisted = next;
  evaluated = false;
};

export const evaluate = () => {
  trusted = isTrustedSource(source);
  const subject = {
    layer,
    source,
    manifest: { capabilities: capabilitiesOf(declared) },
  };
  granted = [...grantedCapabilities(subject, persistedCapabilities(persisted))];
  evaluated = true;
};

export const evaluatedMatchesPolicy = () => {
  if (!evaluated) return true;
  return trusted === expectedSourceTrusted() && sameCaps(granted, expectedGranted());
};

export const trustedResultMatchesSource = () => !evaluated || trusted === isTrustedSource(source);

export const untrustedNeverGetsPrivileged = () => {
  if (!evaluated || expectedTrusted()) return true;
  for (const cap of granted) {
    if (PRIVILEGED.includes(cap)) return false;
  }
  return true;
};

export const grantedIsSubsetOfEffective = () => {
  if (!evaluated) return true;
  const effective = effectiveCaps();
  for (const cap of granted) {
    if (!effective.includes(cap)) return false;
  }
  return true;
};

export const trustedKeepsAllEffectiveGrants = () => {
  if (!evaluated || !expectedTrusted()) return true;
  return sameCaps(granted, effectiveCaps());
};

export const persistedOverridesManifest = () => {
  if (!evaluated || persisted === 'none') return true;
  const persistedCaps = persistedCapabilities(persisted) ?? [];
  const expected = expectedTrusted()
    ? persistedCaps
    : persistedCaps.filter((cap) => !PRIVILEGED.includes(cap));
  return sameCaps(granted, expected);
};
