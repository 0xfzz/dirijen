/**
 * DIRECT type-contract — checks the public `Sessions` method surface declared in
 * `packages/runtime/src/sessions/session/contracts.ts`.
 *
 * State: selected method key from the required public surface.
 * Bounds: 44 public method keys.
 * Properties: every required public method name exists in the `Sessions`
 * TypeScript interface (compile-time enforced by the typed key array) and every
 * selected key is covered. TypeScript erases the interface at runtime; this
 * model is a structural contract guard, not a state-machine model.
 * Exclusions: runtime behavior of each method (owned by turn/facade/recovery
 * and session specs).
 * @covers packages/runtime/src/sessions/session/contracts.ts
 */
import type { Sessions } from '../src/sessions/session/contracts.ts';

type SurfaceKey = keyof Sessions;

const requiredSurface = [
  'create',
  'get',
  'list',
  'prompt',
  'setModel',
  'setMode',
  'setEffort',
  'commands',
  'fork',
  'resumeLatest',
  'models',
  'interrupt',
  'steer',
  'resume',
  'close',
  'messages',
  'search',
  'recall',
  'view',
  'resolvePointer',
  'recallPreview',
  'recallStats',
  'rebuildRecallIndex',
  'snapshot',
  'compact',
  'setConfig',
  'shell',
  'stopTask',
  'mcpServers',
  'prepare',
  'adapterCommands',
  'adapterMcpServers',
  'inspectIntegrations',
  'installIntegration',
  'delete',
  'rollback',
  'importNative',
  'listNative',
  'nativeHistory',
  'agentEvents',
  'recover',
  'settleTurnEnding',
  'detachAdapter',
  'invalidateModels',
  'dispose',
] as const satisfies readonly SurfaceKey[];

let selectedKey: (typeof requiredSurface)[number] = 'create';

export const chooseSurfaceKey = (next: (typeof requiredSurface)[number]) => {
  selectedKey = next;
};

const surfaceKeySet = new Set<string>(requiredSurface);

export const sessionsContractDeclaresCoreSurface = () =>
  requiredSurface.length === 45 &&
  surfaceKeySet.has('create') &&
  surfaceKeySet.has('prompt') &&
  surfaceKeySet.has('snapshot') &&
  surfaceKeySet.has('dispose');

export const selectedSurfaceKeyIsRequired = () => surfaceKeySet.has(selectedKey);
