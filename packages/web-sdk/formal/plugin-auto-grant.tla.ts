/**
 * DIRECT — imports `src/contracts/plugin-auto.ts` (`resolveAutoGrants`, `autoModeProblem`) and checks
 * every combination of two plugins' Auto modes, a shared or separate job, a mention of the second
 * plugin, and one tool of each kind (read, safe write, destructive).
 *
 * State: the last scenario (`modeA`, `modeB`, `sharedJob`, `mentionB`, `toolKind`) and what the
 * production resolver decided (`grantedA`, `grantedB`, `bGrantMode`, `bSwitchRefused`).
 * Bounds: 3 modes x 3 modes x shared/separate x mentioned/not x 3 tool kinds = 108 scenarios.
 * Properties (an oracle written here, not derived from the production code):
 *  - a plugin in mention mode is never granted;
 *  - a destructive tool is never granted, and a write needs `auto-write`;
 *  - two Auto plugins sharing a job are both refused (fail safe);
 *  - a mentioned plugin is never Auto-granted, and an Auto plugin that shares its job gets nothing;
 *  - an Auto plugin with a read tool and no competitor is granted (the resolver is not trivially empty);
 *  - the host refuses to switch a plugin to Auto when an Auto plugin already holds its job.
 * Exclusions: prompt-block rendering (`plugin-index-block.ts`), persistence of modes, the HTTP route.
 */
import {
  type AutoPluginInput,
  autoModeProblem,
  type PluginAutoMode,
  resolveAutoGrants,
} from '../src/contracts/plugin-auto.ts';

type Mode = PluginAutoMode;
type ToolKind = 'read' | 'safe_write' | 'destructive';

let modeA: Mode = 'mention';
let modeB: Mode = 'mention';
let sharedJob = false;
let mentionB = false;
let toolKind: ToolKind = 'read';
let grantedA = false;
let grantedB = false;
let bGrantMode: 'none' | 'read-only' | 'read-write' = 'none';
let bSwitchRefused = false;

const plugin = (id: 'a' | 'b', mode: Mode, claim: string, kind: ToolKind): AutoPluginInput => ({
  id,
  mode,
  claims: [claim],
  useWhen: 'Do the job.',
  tools: [{ name: 't', readOnly: kind === 'read', destructive: kind === 'destructive' }],
});

export const resolveScenario = (a: Mode, b: Mode, shared: boolean, mentioned: boolean, kind: ToolKind) => {
  modeA = a;
  modeB = b;
  sharedJob = shared;
  mentionB = mentioned;
  toolKind = kind;
  const claimB = shared ? 'x.job' : 'y.job';
  const plugins = [plugin('a', a, 'x.job', kind), plugin('b', b, claimB, kind)];
  const { grants } = resolveAutoGrants(plugins, mentioned ? ['b'] : []);
  grantedA = grants.some((grant) => grant.pluginId === 'a');
  const grantB = grants.find((grant) => grant.pluginId === 'b');
  grantedB = grantB !== undefined;
  bGrantMode = grantB === undefined ? 'none' : grantB.mode;
  // The host's check when the user switches B to `b` while A already has `a`.
  bSwitchRefused =
    autoModeProblem([plugin('a', a, 'x.job', kind), plugin('b', 'mention', claimB, kind)], 'b', b) !==
    undefined;
};

export const mentionModeNeverGranted = () =>
  (modeA !== 'mention' || !grantedA) && (modeB !== 'mention' || !grantedB);

export const destructiveNeverGranted = () => toolKind !== 'destructive' || (!grantedA && !grantedB);

export const writeNeedsAutoWrite = () =>
  toolKind !== 'safe_write' ||
  ((!grantedA || modeA === 'auto-write') && (!grantedB || modeB === 'auto-write'));

export const grantModeMatchesTool = () =>
  bGrantMode === 'none' || (toolKind === 'read' ? bGrantMode === 'read-only' : bGrantMode === 'read-write');

export const sharedJobIsExclusive = () =>
  !(sharedJob && modeA !== 'mention' && modeB !== 'mention') || (!grantedA && !grantedB);

export const mentionedPluginNotAutoGranted = () => !mentionB || !grantedB;

export const mentionWinsTheJob = () => !(sharedJob && mentionB) || !grantedA;

export const autoReadIsGrantedWhenUncontested = () =>
  !(modeA !== 'mention' && toolKind === 'read') ||
  (sharedJob && modeB !== 'mention') ||
  (sharedJob && mentionB) ||
  grantedA;

export const switchRefusedWhenJobTaken = () =>
  !(sharedJob && modeA !== 'mention' && modeB !== 'mention') || bSwitchRefused;
