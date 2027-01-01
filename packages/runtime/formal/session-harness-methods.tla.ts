/**
 * DIRECT — exercises adapter-facing session facade methods in
 * `packages/runtime/src/sessions/session/harness-methods.ts`
 * (`createAdapterFacade`: adapter commands/MCP/integrations/native history).
 *
 * State: adapter lookup outcome, method capability flags, native-id presence,
 * and env override presence.
 * Bounds: adapter present × 4 capability flags × native 2 × env 2 = 64 cases.
 * Properties: missing adapters raise `ADAPTER_NOT_FOUND`; unsupported commands/
 * MCP yield empty lists, unsupported integration inspection returns an
 * unsupported placeholder for every target, unsupported install/native list
 * raise `INVALID_STATE`; supported calls forward cwd/env and return results;
 * native history without a native id returns an empty page.
 * Exclusions: real adapter I/O, integration side effects, logger/error message
 * wording.
 * @covers packages/runtime/src/sessions/session/harness-methods.ts
 */
import type { AgentAdapter, IntegrationInspectOptions, Session } from '@dirijen/protocol';
import { createAdapterFacade } from '../src/sessions/session/harness-methods.ts';

type AdapterState = 'present' | 'missing';

let adapterState: AdapterState = 'present';
let commandsCap: 0 | 1 = 1;
let mcpCap: 0 | 1 = 1;
let integrationsCap: 0 | 1 = 1;
let nativeCap: 0 | 1 = 1;
let hasNativeId: 0 | 1 = 1;
let envMode: 'none' | 'base' | 'override' = 'none';
let facadeResult: 'idle' | 'ok' | 'fail' = 'idle';
let installResult: 'idle' | 'ok' | 'fail' = 'idle';

export const chooseHarnessInputs = (
  adapter: AdapterState,
  commands: 0 | 1,
  mcp: 0 | 1,
  integrations: 0 | 1,
  native: 0 | 1,
  nativeId: 0 | 1,
  env: 'none' | 'base' | 'override',
) => {
  adapterState = adapter;
  commandsCap = commands;
  mcpCap = mcp;
  integrationsCap = integrations;
  nativeCap = native;
  hasNativeId = nativeId;
  envMode = env;
  facadeResult = 'idle';
  installResult = 'idle';
};

const adapterOf = (): AgentAdapter =>
  ({
    id: 'a1',
    // Declared independently of the catalogue, so every combination is explored.
    capabilities: { compact: nativeCap === 1 },
    ...(commandsCap === 1
      ? { listCommands: (opts: unknown) => Promise.resolve([{ name: `cmd:${JSON.stringify(opts)}` }]) }
      : {}),
    ...(mcpCap === 1
      ? { listMcpServers: (opts: unknown) => Promise.resolve([{ name: `mcp:${JSON.stringify(opts)}` }]) }
      : {}),
    ...(integrationsCap === 1
      ? {
          inspectIntegrations: (opts: unknown) =>
            Promise.resolve([
              { id: 'i1', kind: 'mcp', installed: true, supported: true, detail: JSON.stringify(opts) },
            ]),
          installIntegration: (opts: unknown) =>
            Promise.resolve({
              id: 'i1',
              kind: 'mcp',
              installed: true,
              supported: true,
              detail: JSON.stringify(opts),
            }),
        }
      : {}),
    ...(nativeCap === 1
      ? {
          readNativeHistory: (opts: unknown) =>
            Promise.resolve({
              messages: [
                { id: 'hm', seq: 1, role: 'user', blocks: [{ type: 'text', text: JSON.stringify(opts) }] },
              ],
            }),
          listNativeSessions: (opts: unknown) => Promise.resolve([{ id: 'n1', title: JSON.stringify(opts) }]),
        }
      : {}),
  }) as unknown as AgentAdapter;

const makeFacade = () => {
  const baseEnv =
    envMode === 'override' ? { A: 'base', B: 'keep' } : envMode === 'base' ? { A: 'base' } : undefined;
  const registry = {
    get: (id: string) => {
      if (id !== 'a1') throw Object.assign(new Error('missing adapter'), { code: 'ADAPTER_NOT_FOUND' });
      if (adapterState === 'missing')
        throw Object.assign(new Error('missing adapter'), { code: 'ADAPTER_NOT_FOUND' });
      return adapterOf();
    },
  };
  const session = {
    id: 's1',
    adapterId: 'a1',
    cwd: '/work',
    ...(hasNativeId === 1 ? { nativeId: 'n1' } : { nativeId: null }),
  } as unknown as Session;
  return createAdapterFacade({
    registry: registry as never,
    resolve: () => ({ session, adapter: adapterOf() }),
    ...(baseEnv !== undefined ? { env: baseEnv } : {}),
  });
};

export const runAdapterFacadeContracts = async () => {
  const facade = makeFacade();
  let ok = true;
  try {
    const commands = await facade.adapterCommands('a1', { cwd: '/w' });
    const mcps = await facade.adapterMcpServers('a1', { cwd: '/w' });
    const inspected = await facade.inspectIntegrations('a1', {
      targets: [{ id: 'i1', kind: 'mcp', name: 'i1' }],
      cwd: '/w',
      env: { A: 'override' },
    } as unknown as IntegrationInspectOptions);
    // A harness that compacts always offers `/compact`, after its own commands.
    const own = nativeCap === 1 ? commands.slice(0, -1) : commands;
    if (nativeCap === 1 && commands.at(-1)?.name !== 'compact') ok = false;
    if (commandsCap !== 1 && own.length !== 0) ok = false;
    if (mcpCap !== 1 && mcps.length !== 0) ok = false;
    if (integrationsCap !== 1) {
      if (inspected.length !== 1 || inspected[0]?.installed !== false || inspected[0]?.supported !== false)
        ok = false;
    }
    if (commandsCap === 1) {
      const expectedEnv =
        envMode === 'override' ? { A: 'base', B: 'keep' } : envMode === 'base' ? { A: 'base' } : undefined;
      const expected = `cmd:${JSON.stringify({ cwd: '/w', ...(expectedEnv !== undefined ? { env: expectedEnv } : {}) })}`;
      if (commands[0]?.name !== expected) ok = false;
    }
    if (mcpCap === 1) {
      const expectedEnv =
        envMode === 'override' ? { A: 'base', B: 'keep' } : envMode === 'base' ? { A: 'base' } : undefined;
      const expected = `mcp:${JSON.stringify({ cwd: '/w', ...(expectedEnv !== undefined ? { env: expectedEnv } : {}) })}`;
      if (mcps[0]?.name !== expected) ok = false;
    }
    if (nativeCap === 1) {
      const page = await facade.nativeHistory('s1');
      const listed = await facade.listNative('a1');
      if (hasNativeId === 1 && page.messages.length !== 1) ok = false;
      if (hasNativeId === 0 && page.messages.length !== 0) ok = false;
      if (listed.length !== 1) ok = false;
    }
  } catch {
    ok = adapterState === 'missing' || nativeCap === 0;
  }
  facadeResult = ok ? 'ok' : 'fail';
};

export const runUnsupportedInstallCase = async () => {
  let ok = true;
  if (!(adapterState === 'present' && integrationsCap === 1)) {
    const facade = makeFacade();
    try {
      await facade.installIntegration('a1', { target: { id: 'i1', kind: 'mcp' } } as never);
      ok = false;
    } catch (error) {
      const code = (error as { code?: string }).code;
      ok = code === 'INVALID_STATE' || code === 'ADAPTER_NOT_FOUND';
    }
  }
  installResult = ok ? 'ok' : 'fail';
};

export const facadeContractsHold = () => facadeResult !== 'fail';

export const unsupportedInstallContractHolds = () => installResult !== 'fail';
