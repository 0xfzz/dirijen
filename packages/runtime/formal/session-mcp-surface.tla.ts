/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/mcp-surface.ts`
 * (`mergeSessionMcpServers`, `sanitizeHostMcpStatus`, `sanitizeMcpSpecTarget`,
 * `HOST_MCP_SERVER_NAME`) for host-only MCP merge, capability gating, reserved
 * name override, dedupe/idempotence, non-mutation, and secret-free status.
 *
 * State: adapter capability case, persisted/host preset case, status spec case,
 * merged output names, host-applied names, and evaluated safety/determinism
 * flags.
 * Bounds: 2 adapter modes × 5 persisted presets × 5 host presets × 2 status
 * presets = 100 input cells; result/host-applied name arrays are bounded to the
 * three fixed synthetic server names.
 * Properties: merged names match the independent first-occurrence/last-wins/
 * host-override oracle; every output name is non-empty and unique; host specs
 * are applied iff `capabilities.mcp === true`; unsupported adapters omit host
 * specs and preserve persisted specs; merging is idempotent and deterministic;
 * inputs are never mutated; in-memory host launch specs keep env while sanitized
 * status entries never expose env, synthetic secrets, URL credentials, or query
 * tokens and use session/host scoping.
 * Exclusions: URL-origin sanitization (`new URL` branch is unsupported by
 * TLA-ts and covered by Layer-4 property tests), real SQLite/event persistence
 * and runtime launch wiring (`session-mcp.tla.ts`, `handles.tla.ts`,
 * integration tests), logger text.
 * @covers packages/runtime/src/sessions/session/mcp-surface.ts
 */
import type { McpServerSpec } from '@dirijen/protocol';
import {
  HOST_MCP_SERVER_NAME,
  mergeSessionMcpServers,
  sanitizeHostMcpStatus,
  sanitizeMcpSpecTarget,
} from '../src/sessions/session/mcp-surface.ts';

type AdapterMode = 'mcp_on' | 'mcp_off';
type PersistedCase = 'none' | 'user_only' | 'reserved_user' | 'duplicates' | 'blank';
type HostCase = 'none' | 'reserved' | 'collision' | 'extra' | 'blank_host';
type StatusCase = 'stdio_command' | 'stdio_option';
type StatusTarget = 'dirijen mcp' | 'node' | 'none';
type SpecName = 'dirijen' | 'alpha' | 'gamma';
type LastAction = 'idle' | 'evaluate';

const SECRET_ENV = 'SYNTHETIC_HOST_SECRET';
const SECRET_URL_PASS = 'SYNTHETIC_URL_PASS';
const SECRET_QUERY = 'SYNTHETIC_QUERY_TOKEN';

let adapterMode: AdapterMode = 'mcp_on';
let persistedCase: PersistedCase = 'none';
let hostCase: HostCase = 'none';
let statusCase: StatusCase = 'stdio_command';
let lastAction: LastAction = 'idle';
let resultNames: SpecName[] = [];
let hostAppliedNames: SpecName[] = [];
let hostSupported = false;
let omittedUnsupportedHost = false;
let outputNamesValid = true;
let hostOverrideWon = true;
let persistedUntouched = true;
let mergeIdempotent = true;
let orderDeterministic = true;
let capabilityGateHolds = true;
let statusCountMatches = true;
let statusNoSecrets = true;
let statusNoEnv = true;
let statusTargetSanitized = true;
let statusTarget: StatusTarget = 'none';
let statusSourceScoped = true;
let memoryLaunchKeepsEnv = true;

const persistedSpecsFor = (mode: PersistedCase): McpServerSpec[] => {
  if (mode === 'none') return [];
  if (mode === 'user_only') {
    return [{ name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha', args: ['serve'] }];
  }
  if (mode === 'reserved_user') {
    return [
      {
        name: HOST_MCP_SERVER_NAME,
        transport: 'stdio',
        command: '/opt/user/bin/dirijen',
        args: ['mcp', '--user'],
        env: [{ name: 'USER_ENV', value: 'user-secret' }],
      },
      { name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha' },
    ];
  }
  if (mode === 'duplicates') {
    return [
      { name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha-old' },
      { name: 'alpha', transport: 'http', url: 'https://alpha.example.com/sse' },
    ];
  }
  return [
    { name: '   ', transport: 'stdio', command: 'ignored' },
    { name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha' },
  ];
};

const hostSpecsFor = (mode: HostCase): McpServerSpec[] => {
  if (mode === 'none') return [];
  if (mode === 'reserved') {
    return [
      {
        name: HOST_MCP_SERVER_NAME,
        transport: 'stdio',
        command: '/opt/synthetic/bin/dirijen',
        args: ['mcp'],
        env: [{ name: 'DIRIJEN_MCP_TOKEN', value: SECRET_ENV }],
      },
    ];
  }
  if (mode === 'collision') {
    return [
      {
        name: 'alpha',
        transport: 'http',
        url: `https://user:${SECRET_URL_PASS}@alpha.example.com/override?token=${SECRET_QUERY}#frag`,
        env: [{ name: 'ALPHA_TOKEN', value: SECRET_ENV }],
      },
    ];
  }
  if (mode === 'extra') {
    return [
      {
        name: 'gamma',
        transport: 'stdio',
        command: '/opt/tools/gamma',
        args: ['--flag'],
        env: [{ name: 'GAMMA_TOKEN', value: SECRET_ENV }],
      },
    ];
  }
  return [
    { name: '', transport: 'stdio', command: 'ignored' },
    {
      name: HOST_MCP_SERVER_NAME,
      transport: 'stdio',
      command: '/opt/synthetic/bin/dirijen',
      args: ['mcp'],
      env: [{ name: 'DIRIJEN_MCP_TOKEN', value: SECRET_ENV }],
    },
  ];
};

const oraclePersistedNames = (mode: PersistedCase): SpecName[] => {
  if (mode === 'none') return [];
  if (mode === 'user_only' || mode === 'duplicates' || mode === 'blank') return ['alpha'];
  return ['dirijen', 'alpha'];
};

const oracleHostNames = (mode: HostCase): SpecName[] => {
  if (mode === 'none') return [];
  if (mode === 'reserved' || mode === 'blank_host') return ['dirijen'];
  if (mode === 'collision') return ['alpha'];
  return ['gamma'];
};

const oracleNames = (adapter: AdapterMode, persisted: PersistedCase, host: HostCase): SpecName[] => {
  let names: SpecName[] = [...oraclePersistedNames(persisted)];
  if (adapter === 'mcp_on') {
    for (const name of oracleHostNames(host)) {
      if (!names.includes(name)) names = [...names, name];
    }
  }
  return names;
};

const oracleHostApplied = (adapter: AdapterMode, host: HostCase): SpecName[] =>
  adapter === 'mcp_on' ? oracleHostNames(host) : [];

const sameNames = (left: SpecName[], right: SpecName[]): boolean => {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
};

export const evaluate = (
  adapter: AdapterMode,
  persisted: PersistedCase,
  host: HostCase,
  status: StatusCase,
) => {
  const persistedSpecs = persistedSpecsFor(persisted);
  const hostSpecs = hostSpecsFor(host);
  const persistedJson = JSON.stringify(persistedSpecs);
  const hostJson = JSON.stringify(hostSpecs);
  const adapterValue = {
    capabilities: { streaming: true, resume: false, mcp: adapter === 'mcp_on', images: false },
  };
  const result = mergeSessionMcpServers({
    adapter: adapterValue,
    persisted: persistedSpecs,
    host: hostSpecs,
  });
  const resultNameList: SpecName[] = result.servers.map((spec) => spec.name as SpecName);
  const appliedNameList: SpecName[] = result.hostApplied.map((spec) => spec.name as SpecName);

  let namesValid = true;
  for (let index = 0; index < resultNameList.length; index += 1) {
    const current = resultNameList[index];
    if (current === undefined || current.trim() === '') namesValid = false;
    for (let other = index + 1; other < resultNameList.length; other += 1) {
      if (resultNameList[other] === current) namesValid = false;
    }
  }

  let wins = true;
  const validHostSpecs = hostSpecs.filter((spec) => spec.name.trim() !== '');
  if (adapter === 'mcp_on') {
    for (const hostSpec of validHostSpecs) {
      const merged = result.servers.find((spec) => spec.name === hostSpec.name);
      if (merged === undefined || JSON.stringify(merged) !== JSON.stringify(hostSpec)) wins = false;
    }
  } else {
    for (const merged of result.servers) {
      for (const hostSpec of validHostSpecs) {
        if (merged.name === hostSpec.name && JSON.stringify(merged) === JSON.stringify(hostSpec)) {
          wins = false;
        }
      }
    }
  }

  const repeated = mergeSessionMcpServers({
    adapter: adapterValue,
    persisted: persistedSpecs,
    host: hostSpecs,
  });
  const idempotent = mergeSessionMcpServers({
    adapter: adapterValue,
    persisted: result.servers,
    host: hostSpecs,
  });

  const statusSpecs =
    status === 'stdio_command'
      ? hostSpecsFor('reserved')
      : [
          {
            name: 'gamma',
            transport: 'stdio' as const,
            command: '/usr/bin/node',
            args: ['--inspect', SECRET_QUERY],
            env: [{ name: 'GAMMA_TOKEN', value: SECRET_ENV }],
          },
        ];
  const statuses = sanitizeHostMcpStatus(statusSpecs, { source: 'session', scope: 'host' });
  const statusJson = JSON.stringify(statuses);
  const expectedTarget =
    status === 'stdio_command' ? sanitizeMcpSpecTarget(hostSpecsFor('reserved')[0] as McpServerSpec) : 'node';

  adapterMode = adapter;
  persistedCase = persisted;
  hostCase = host;
  statusCase = status;
  lastAction = 'evaluate';
  resultNames = resultNameList;
  hostAppliedNames = appliedNameList;
  hostSupported = result.hostSupported;
  omittedUnsupportedHost = result.omittedUnsupportedHost;
  outputNamesValid = namesValid;
  hostOverrideWon = wins;
  persistedUntouched =
    JSON.stringify(persistedSpecs) === persistedJson && JSON.stringify(hostSpecs) === hostJson;
  mergeIdempotent = JSON.stringify(idempotent.servers) === JSON.stringify(result.servers);
  orderDeterministic = JSON.stringify(repeated) === JSON.stringify(result);
  capabilityGateHolds =
    result.hostSupported === (adapter === 'mcp_on') &&
    sameNames(appliedNameList, oracleHostApplied(adapter, host)) &&
    result.omittedUnsupportedHost === (adapter === 'mcp_off' && validHostSpecs.length > 0);
  statusCountMatches = statuses.length === 1;
  statusNoSecrets =
    !statusJson.includes(SECRET_ENV) &&
    !statusJson.includes(SECRET_URL_PASS) &&
    !statusJson.includes(SECRET_QUERY) &&
    !statusJson.includes('DIRIJEN_MCP_TOKEN');
  statusNoEnv = !statusJson.includes('"env"');
  statusTargetSanitized = statuses[0]?.target === expectedTarget;
  statusTarget =
    statuses[0]?.target === 'dirijen mcp' ? 'dirijen mcp' : statuses[0]?.target === 'node' ? 'node' : 'none';
  statusSourceScoped = statuses.every(
    (entry) => entry.source === 'session' && entry.scope === 'host' && entry.status === 'configured',
  );
  const launchJson = JSON.stringify(result.servers);
  memoryLaunchKeepsEnv =
    adapter === 'mcp_on' && validHostSpecs.length > 0
      ? launchJson.includes(SECRET_ENV)
      : !launchJson.includes(SECRET_ENV);
};

export const mergeNamesMatchOracle = () =>
  lastAction !== 'evaluate' || sameNames(resultNames, oracleNames(adapterMode, persistedCase, hostCase));

export const hostAppliedMatchesOracle = () =>
  lastAction !== 'evaluate' || sameNames(hostAppliedNames, oracleHostApplied(adapterMode, hostCase));

export const outputNamesUniqueNonEmpty = () => lastAction !== 'evaluate' || outputNamesValid;
export const hostSpecWinsSameName = () => lastAction !== 'evaluate' || hostOverrideWon;
export const inputsNeverMutated = () => lastAction !== 'evaluate' || persistedUntouched;
export const mergeIsIdempotent = () => lastAction !== 'evaluate' || mergeIdempotent;
export const mergeIsDeterministic = () => lastAction !== 'evaluate' || orderDeterministic;
export const capabilityGateHoldsAlways = () => lastAction !== 'evaluate' || capabilityGateHolds;
export const statusEntriesMatchHostPresence = () => lastAction !== 'evaluate' || statusCountMatches;
export const statusNeverLeaksSecrets = () => lastAction !== 'evaluate' || statusNoSecrets;
export const statusNeverCarriesEnv = () => lastAction !== 'evaluate' || statusNoEnv;
export const statusTargetsAreSanitized = () =>
  lastAction !== 'evaluate' ||
  (statusTargetSanitized &&
    ((statusCase === 'stdio_command' && statusTarget === 'dirijen mcp') ||
      (statusCase === 'stdio_option' && statusTarget === 'node')));

export const hostCapabilityFlagsMatchInputs = () =>
  lastAction !== 'evaluate' ||
  (hostSupported === (adapterMode === 'mcp_on') &&
    omittedUnsupportedHost === (adapterMode === 'mcp_off' && hostCase !== 'none'));
export const statusEntriesAreSessionHostScoped = () => lastAction !== 'evaluate' || statusSourceScoped;
export const launchMemoryKeepsHostEnv = () => lastAction !== 'evaluate' || memoryLaunchKeepsEnv;
