/**
 * DIRECT — exercises `packages/web-sdk/src/plugins/lifecycle-types.ts`
 * (`assertTransition`, `canTransition`, `assertPluginCapability`,
 * `satisfiesApiVersion`, `isRunning`, `safeModeExcludes`,
 * `apiVersionMismatchMessage`, `missingRequirementMessage`,
 * `activationExclusion`, `assertActivatable`) and
 * `packages/web-sdk/src/plugins/manifest.ts` (`hasGrantedCapability`,
 * `PLUGIN_LIFECYCLE_STATES`, `PLUGIN_CAPABILITIES`) plus the pure plugin path
 * and protected-route helpers (`pluginApiBase`, `pluginDistAssetPath`,
 * `pluginAssetUrl`, `pluginDistAssetPathFromUrl`, `isProtectedApiPath`).
 *
 * State: `checked` flag, `transitionPairs`/`capabilityPairs`/`semverCases`
 * counters, and the `failures` list (empty on success).
 * Bounds: all 11 x 11 lifecycle state pairs; 6 capability-grant presets
 * (including non-privileged `agent:tools`) x all 19 capabilities; 13 fixed
 * semver/guard fixtures. One guarded action checks every pair once. No
 * constraints or symmetry reductions.
 * Exclusions: manager hook/persistence behavior (see plugin-manager.tla.ts).
 */
import {
  activationExclusion,
  apiVersionMismatchMessage,
  assertActivatable,
  assertPluginCapability,
  assertTransition,
  canTransition,
  isRunning,
  missingRequirementMessage,
  safeModeExcludes,
  satisfiesApiVersion,
} from '../src/plugins/lifecycle-types.ts';
import {
  hasGrantedCapability,
  PLUGIN_CAPABILITIES,
  PLUGIN_LIFECYCLE_STATES,
  type PluginCapability,
  type PluginLifecycleState,
} from '../src/plugins/manifest.ts';
import {
  pluginApiBase,
  pluginAssetUrl,
  pluginDistAssetPath,
  pluginDistAssetPathFromUrl,
} from '../src/plugins/plugin-paths.ts';
import { isProtectedApiPath, PROTECTED_API_PREFIXES } from '../src/plugins/protected-routes.ts';

type ErrorInfo = { code: string; status: number; message: string };

const errorInfo = (error: unknown): ErrorInfo => {
  if (typeof error === 'object' && error !== null) {
    const record = error as { code?: unknown; status?: unknown; message?: unknown };
    return {
      code: typeof record.code === 'string' ? record.code : 'UNKNOWN',
      status: typeof record.status === 'number' ? record.status : 0,
      message: typeof record.message === 'string' ? record.message : '',
    };
  }
  return { code: 'UNKNOWN', status: 0, message: '' };
};

const CAPABILITY_GRANTS: readonly (readonly PluginCapability[])[] = [
  [],
  ['ui:contribute'],
  ['ui:slots'],
  ['ui:override'],
  ['commands:register'],
  ['agent:tools'],
];

let checked = false;
let transitionPairs = 0;
let capabilityPairs = 0;
let semverCases = 0;
let failures: string[] = [];

const SEMVER_CASES: readonly (readonly [string | undefined, string | undefined, boolean])[] = [
  ['^1.2.3', '1.9.0', true],
  ['^1.2.3', '1.2.2', false],
  ['^0.2.3', '0.2.9', true],
  ['^0.2.3', '0.3.0', false],
  ['~1.2.3', '1.2.9', true],
  ['~1.2.3', '1.3.0', false],
  ['>=1.0.0 <2.0.0', '1.2.3', true],
  ['>=1.0.0 <2.0.0', '2.0.0', false],
  ['^2', '1.2.3', false],
  ['^2.0.0', '2.1.0', true],
  ['>=1.0.0 || ^2.0.0', '2.5.0', true],
  ['unparsed-range', '1.2.3', true],
  ['^1.0.0', undefined, true],
];

export const checkAllGuards = () => {
  if (checked) return;
  checked = true;
  const found: string[] = [];
  let transitions = 0;
  let capabilities = 0;

  for (const from of PLUGIN_LIFECYCLE_STATES) {
    for (const to of PLUGIN_LIFECYCLE_STATES) {
      transitions += 1;
      if (canTransition(from, to)) {
        try {
          assertTransition(from, to, 'p');
        } catch (error) {
          found.push(`legal transition threw ${from}->${to}: ${errorInfo(error).code}`);
        }
      } else {
        try {
          assertTransition(from, to, 'p');
          found.push(`illegal transition allowed ${from}->${to}`);
        } catch (error) {
          const info = errorInfo(error);
          if (info.code !== 'INVALID_STATE' || info.status !== 409 || !info.message.includes("plugin 'p'")) {
            found.push(
              `illegal transition wrong error ${from}->${to}: ${info.code}/${info.status}/${info.message}`,
            );
          }
        }
      }
    }
  }

  for (const granted of CAPABILITY_GRANTS) {
    for (const required of PLUGIN_CAPABILITIES) {
      capabilities += 1;
      const allowed = hasGrantedCapability(granted, required);
      try {
        assertPluginCapability('p', granted, required, 'probe');
        if (!allowed) {
          found.push(`capability guard allowed ${required} for ${granted.join('+') || 'none'}`);
        }
      } catch (error) {
        const info = errorInfo(error);
        if (allowed) {
          found.push(`capability guard denied ${required} for ${granted.join('+') || 'none'}`);
        } else if (info.code !== 'CAPABILITY_DENIED' || info.status !== 403) {
          found.push(`capability guard wrong error ${required}: ${info.code}/${info.status}/${info.message}`);
        }
      }
    }
  }

  let semvers = 0;
  for (const fixture of SEMVER_CASES) {
    semvers += 1;
    if (satisfiesApiVersion(fixture[0], fixture[1]) !== fixture[2]) {
      found.push(`satisfiesApiVersion mismatch for ${String(fixture[0])} vs ${String(fixture[1])}`);
    }
  }

  for (const status of PLUGIN_LIFECYCLE_STATES) {
    const expected = status === 'active' || status === 'degraded' || status === 'initialized';
    if (isRunning(status) !== expected || isRunning({ status }) !== expected) {
      found.push(`isRunning wrong for ${status}`);
    }
  }
  if (safeModeExcludes({ layer: 'builtin' }, true) || !safeModeExcludes({ layer: 'user' }, true)) {
    found.push('safeModeExcludes policy mismatch');
  }
  const guardPlugin = {
    id: 'needs',
    layer: 'user' as const,
    manifest: { id: 'needs', displayName: 'Needs', apiVersion: '^2.0.0', requires: ['core'] },
  };
  if (apiVersionMismatchMessage(guardPlugin, '2.1.0') !== null) {
    found.push('apiVersionMismatchMessage rejected compatible version');
  }
  if (apiVersionMismatchMessage(guardPlugin, '1.9.0') === null) {
    found.push('apiVersionMismatchMessage accepted incompatible version');
  }
  const statusOfActive = (id: string): PluginLifecycleState | undefined =>
    id === 'core' ? 'active' : undefined;
  if (missingRequirementMessage('needs', ['core'], statusOfActive) !== null) {
    found.push('missingRequirementMessage rejected active dependency');
  }
  if (missingRequirementMessage('needs', ['core'], () => 'disabled') === null) {
    found.push('missingRequirementMessage accepted disabled dependency');
  }
  const activeGuard = { hostApiVersion: '2.0.0', statusOf: statusOfActive, checkRequires: true };
  if (activationExclusion(guardPlugin, activeGuard) !== null) {
    found.push('activationExclusion rejected valid activation');
  }
  const guardCases: readonly {
    readonly options: {
      readonly safeMode?: boolean;
      readonly hostApiVersion?: string;
      readonly statusOf?: (id: string) => PluginLifecycleState | undefined;
      readonly checkRequires?: boolean;
    };
    readonly reason: 'safe_mode' | 'api_version' | 'requires';
  }[] = [
    {
      options: { safeMode: true, hostApiVersion: '2.0.0', statusOf: statusOfActive },
      reason: 'safe_mode',
    },
    {
      options: { hostApiVersion: '1.9.0', statusOf: statusOfActive },
      reason: 'api_version',
    },
    {
      options: { hostApiVersion: '2.0.0', statusOf: () => 'disabled' },
      reason: 'requires',
    },
  ];
  for (const guardCase of guardCases) {
    const exclusion = activationExclusion(guardPlugin, guardCase.options);
    if (exclusion?.reason !== guardCase.reason) {
      found.push(`activationExclusion expected ${guardCase.reason} got ${exclusion?.reason ?? 'none'}`);
    }
  }
  try {
    assertActivatable(guardPlugin, activeGuard);
  } catch {
    found.push('assertActivatable rejected valid activation');
  }
  try {
    assertActivatable(guardPlugin, {
      safeMode: true,
      hostApiVersion: '2.0.0',
      statusOf: statusOfActive,
      checkRequires: true,
    });
    found.push('assertActivatable ignored safe mode');
  } catch (error) {
    if (errorInfo(error).code !== 'INVALID_STATE' || errorInfo(error).status !== 409) {
      found.push('assertActivatable wrong safe-mode error');
    }
  }
  if (
    pluginApiBase('a/b') !== '/api/plugins/a%2Fb' ||
    pluginDistAssetPath('./dist/custom/app.js') !== 'custom/app.js' ||
    pluginDistAssetPath('../outside.js') !== null ||
    pluginDistAssetPath('./build/app.js') !== null ||
    pluginAssetUrl('p', './dist/custom/app.js') !== '/api/plugins/p/assets/custom/app.js' ||
    pluginDistAssetPathFromUrl('p', '/api/plugins/p/assets/custom/app.js') !== 'custom/app.js'
  ) {
    found.push('plugin path helper policy mismatch');
  }
  if (
    !PROTECTED_API_PREFIXES.some((prefix) => prefix === '/api/coordination') ||
    !isProtectedApiPath('/api/coordination/runs') ||
    isProtectedApiPath('/api/plugins/p', 'p') ||
    !isProtectedApiPath('/api/plugins/other', 'p')
  ) {
    found.push('protected route registry policy mismatch');
  }

  transitionPairs = transitions;
  capabilityPairs = capabilities;
  semverCases = semvers;
  failures = found;
};

export const guardChecksPass = () => {
  if (!checked) return true;
  return (
    transitionPairs === PLUGIN_LIFECYCLE_STATES.length * PLUGIN_LIFECYCLE_STATES.length &&
    capabilityPairs === CAPABILITY_GRANTS.length * PLUGIN_CAPABILITIES.length &&
    semverCases === SEMVER_CASES.length &&
    failures.length === 0
  );
};
