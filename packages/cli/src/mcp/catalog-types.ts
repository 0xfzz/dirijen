/**
 * Declarative MCP/agent catalog types and broker method vocabulary.
 * Pure module (no Node/platform imports) so formal models can import it.
 */

export const FORBIDDEN_OVERRIDE_KEYS = ['actor', 'actorId', 'claims', 'auth', 'token'] as const;
export type ForbiddenOverrideKey = (typeof FORBIDDEN_OVERRIDE_KEYS)[number];

/** Internal broker liveness/port-handshake methods; not agent tools. */
export const INTERNAL_BROKER_METHODS = ['ping', 'coord.hello'] as const;

export const BROKER_METHODS = [
  'catalog.list',
  'catalog.get',
  'catalog.recommend',
  'catalog.discover',
  'catalog.set',
  'catalog.remove',
  'participants.spawn',
  'participants.attach',
  'participants.cancel',
  'participants.progress',
  'participants.report',
  'delegations.handover',
  'coord.status',
  'messages.send',
  'messages.reply',
  'messages.inbox',
  'messages.wait',
  'workspace.diff',
  'workspace.integrate',
  'wait',
  'events.read',
  'events.append',
  'state.get',
  'state.put',
  'state.list',
  'state.delete',
  'runs.create',
  'runs.get',
  'runs.list',
  'runs.update',
  'runs.close',
] as const;
export type BrokerMethodName = (typeof BROKER_METHODS)[number];

export type ParamType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'json';

export interface ParamSpec {
  readonly name: string;
  readonly type: ParamType;
  readonly description: string;
  readonly enum?: readonly string[];
  readonly nullable?: boolean;
  readonly arrayItem?: 'string' | 'number' | 'object';
  readonly itemEnum?: readonly string[];
  readonly properties?: Readonly<Record<string, ParamSpec>>;
  readonly requiredProperties?: readonly string[];
}

export interface CliBinding {
  readonly command: string;
  readonly variant?: string;
  readonly flags: readonly string[];
}

export interface ToolActionSpec {
  readonly action: string;
  readonly method: BrokerMethodName;
  readonly required: readonly string[];
  readonly allowed: readonly string[];
}

export type ToolFamily = 'agent' | 'recall' | 'plugin' | 'skills';

export interface McpToolSpec {
  readonly name: string;
  readonly family: ToolFamily;
  readonly description: string;
  readonly params: readonly ParamSpec[];
  readonly required?: readonly string[];
  readonly actionParam?: string;
  readonly defaultAction?: string;
  readonly actions?: readonly ToolActionSpec[];
  readonly requiredUnless?: readonly { readonly key: string; readonly unlessTrue: string }[];
  readonly oneOfRequired?: readonly (readonly string[])[];
}

export interface BrokerMethodBinding {
  readonly method: BrokerMethodName;
  readonly tool: string;
  readonly action?: string;
  readonly condition?: string;
  readonly routes?: readonly {
    readonly tool: string;
    readonly action?: string;
    readonly condition?: string;
  }[];
  readonly cli: readonly CliBinding[];
}
