/**
 * DIRECT — exercises `packages/web-sdk/src/plugins/lifecycle-types.ts`
 * (`assertTransition`, `canTransition`, `assertPluginCapability`) and
 * `packages/web-sdk/src/plugins/manifest.ts` (`hasGrantedCapability`,
 * `PLUGIN_LIFECYCLE_STATES`, `PLUGIN_CAPABILITIES`).
 *
 * State: `checked` flag, `transitionPairs`/`capabilityPairs` counters, and the
 * `failures` list (empty on success).
 * Bounds: all 11 x 11 lifecycle state pairs; 5 capability-grant presets x all
 * 15 capabilities. One guarded action checks every pair once.
 * No constraints or symmetry reductions.
 * Exclusions: `satisfiesApiVersion` (`Bun.semver` unavailable in TLA-ts's
 * Node realm), manager hook/persistence behavior (see plugin-manager.tla.ts).
 */
import { assertPluginCapability, assertTransition, canTransition } from '../src/plugins/lifecycle-types.ts';
import {
  hasGrantedCapability,
  PLUGIN_CAPABILITIES,
  PLUGIN_LIFECYCLE_STATES,
  type PluginCapability,
} from '../src/plugins/manifest.ts';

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
];

let checked = false;
let transitionPairs = 0;
let capabilityPairs = 0;
let failures: string[] = [];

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

  transitionPairs = transitions;
  capabilityPairs = capabilities;
  failures = found;
};

export const guardChecksPass = () => {
  if (!checked) return true;
  return (
    transitionPairs === PLUGIN_LIFECYCLE_STATES.length * PLUGIN_LIFECYCLE_STATES.length &&
    capabilityPairs === CAPABILITY_GRANTS.length * PLUGIN_CAPABILITIES.length &&
    failures.length === 0
  );
};
