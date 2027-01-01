/**
 * Declarative MCP/agent operation catalog.
 *
 * Maps every broker method to its MCP tool/action route, parameter schema, and
 * existing `dirijen agent` CLI command metadata. Re-exports the pure tool
 * specifications from `tool-definitions.ts`; `server.ts`, `agent.ts`, parity
 * tests, and formal models import this module directly.
 */
import {
  type BrokerMethodBinding,
  type CliBinding,
  FORBIDDEN_OVERRIDE_KEYS,
  type McpToolSpec,
  type ParamSpec,
} from './catalog-types.ts';
import { McpToolError } from './protocol.ts';
import { MCP_TOOL_SPECS, toolSpecFor } from './tool-definitions.ts';

export {
  BROKER_METHODS,
  type BrokerMethodBinding,
  type BrokerMethodName,
  type CliBinding,
  FORBIDDEN_OVERRIDE_KEYS,
  type ForbiddenOverrideKey,
  INTERNAL_BROKER_METHODS,
  type McpToolSpec,
  type ParamSpec,
  type ToolActionSpec,
  type ToolFamily,
} from './catalog-types.ts';
export {
  AGENT_TOOL_NAMES,
  MCP_TOOL_SPECS,
  PLUGIN_TOOL_NAMES,
  RECALL_TOOL_NAMES,
  toolSpecFor,
  toolsForFamily,
} from './tool-definitions.ts';

const cli = (command: string, flags: readonly string[], variant?: string): CliBinding =>
  variant === undefined ? { command, flags } : { command, variant, flags };

export const BROKER_METHOD_BINDINGS: readonly BrokerMethodBinding[] = [
  {
    method: 'catalog.list',
    tool: 'agent_catalog',
    action: 'list',
    cli: [cli('catalog', ['cwd', 'all', 'max-cost', 'json'], 'list')],
  },
  { method: 'catalog.get', tool: 'agent_catalog', action: 'get', cli: [] },
  {
    method: 'catalog.recommend',
    tool: 'agent_catalog',
    action: 'recommend',
    cli: [cli('catalog', ['for', 'max-cost', 'exclude', 'cwd', 'json'], 'recommend')],
  },
  {
    method: 'catalog.discover',
    tool: 'agent_catalog',
    action: 'discover',
    cli: [cli('catalog', ['discover', 'json'], 'discover')],
  },
  {
    method: 'catalog.set',
    tool: 'agent_catalog_set',
    cli: [
      cli(
        'catalog',
        [
          'adapter',
          'model',
          'cost',
          'capabilities',
          'good-for',
          'avoid-for',
          'effort',
          'permission',
          'title',
          'priority',
          'disable',
          'scope',
          'cwd',
          'json',
        ],
        'set',
      ),
    ],
  },
  {
    method: 'catalog.remove',
    tool: 'agent_catalog_remove',
    cli: [cli('catalog', ['scope', 'cwd', 'json'], 'remove')],
  },
  {
    method: 'participants.spawn',
    tool: 'agent_spawn',
    cli: [
      cli('spawn', [
        'profile',
        'for',
        'adapter',
        'model',
        'max-cost',
        'max-child-cost',
        'role',
        'name',
        'root',
        'parent',
        'effort',
        'permission',
        'workspace',
        'include-dirty',
        'allow-spawn',
        'explicit-settle',
        'wake-parent',
        'cwd',
        'exclude',
        'idempotency-key',
        'meta',
        'max-turns',
        'max-concurrent',
        'max-depth',
        'turn-timeout',
        'base-ref',
        'from-participant',
        'depends-on',
        'on-dep-failure',
        'inspect',
        'defer',
        'task',
        'task-stdin',
        'wait',
        'timeout',
        'json',
      ]),
    ],
  },
  {
    method: 'participants.attach',
    tool: 'agent_attach',
    cli: [cli('attach', ['role', 'name', 'root', 'parent', 'cwd', 'explicit-settle', 'json'])],
  },
  {
    method: 'participants.cancel',
    tool: 'agent_cancel',
    cli: [cli('cancel', ['reason', 'cascade', 'json'])],
  },
  {
    method: 'participants.progress',
    tool: 'agent_progress',
    cli: [cli('progress', ['json'])],
  },
  {
    method: 'participants.report',
    tool: 'agent_report',
    cli: [cli('report', ['outcome', 'summary', 'artifact', 'json'])],
  },
  {
    method: 'delegations.handover',
    tool: 'agent_delegate',
    cli: [cli('delegate', ['to', 'task', 'task-stdin', 'json'])],
  },
  {
    method: 'coord.status',
    tool: 'agent_status',
    cli: [cli('status', ['root', 'role', 'state', 'json'])],
  },
  {
    method: 'messages.send',
    tool: 'agent_send',
    routes: [
      { tool: 'agent_ask', action: 'question' },
      { tool: 'agent_ask', action: 'escalation' },
      { tool: 'agent_channel', action: 'post' },
    ],
    cli: [
      cli('send', [
        'to',
        'kind',
        'thread',
        'options',
        'steer',
        'queue',
        'no-wake',
        'idempotency-key',
        'meta',
        'json',
      ]),
      cli('ask', ['to', 'options', 'thread', 'timeout', 'no-wait', 'json']),
      cli('channel', ['thread', 'kind', 'meta', 'json'], 'post'),
    ],
  },
  {
    method: 'messages.reply',
    tool: 'agent_reply',
    cli: [cli('reply', ['answer', 'option', 'detail', 'json'])],
  },
  {
    method: 'messages.inbox',
    tool: 'agent_inbox',
    routes: [{ tool: 'agent_channel', action: 'read' }],
    cli: [
      cli('inbox', ['unread', 'no-ack', 'thread', 'limit', 'wait', 'timeout', 'json']),
      cli('channel', ['after-seq', 'thread', 'limit', 'json'], 'read'),
    ],
  },
  {
    method: 'messages.wait',
    tool: 'agent_inbox',
    condition: 'wait: true',
    routes: [
      { tool: 'agent_ask', condition: 'unless noWait: true' },
      { tool: 'agent_channel', action: 'read', condition: 'wait: true' },
    ],
    cli: [
      cli('inbox', ['thread', 'wait', 'timeout', 'json'], 'inbox wait'),
      cli('ask', ['to', 'options', 'thread', 'timeout', 'no-wait', 'json'], 'ask wait'),
      cli('channel', ['after-seq', 'thread', 'wait', 'timeout', 'json'], 'read wait'),
    ],
  },
  {
    method: 'workspace.diff',
    tool: 'agent_diff',
    cli: [cli('diff', ['stat', 'json'])],
  },
  {
    method: 'workspace.integrate',
    tool: 'agent_integrate',
    cli: [cli('integrate', ['strategy', 'dry-run', 'keep-conflict', 'keep-worktree', 'json'])],
  },
  {
    method: 'wait',
    tool: 'agent_wait',
    cli: [
      cli('wait', ['after-seq', 'root', 'types', 'subject', 'subjects', 'mode', 'timeout', 'json']),
      cli('spawn', ['wait', 'timeout', 'root'], 'spawn wait'),
    ],
  },
  {
    method: 'events.read',
    tool: 'agent_events',
    cli: [cli('events', ['after-seq', 'root', 'types', 'subject', 'limit', 'json'])],
  },
  {
    method: 'events.append',
    tool: 'agent_event_emit',
    cli: [cli('event', ['data', 'root', 'subject', 'json'], 'emit')],
  },
  {
    method: 'state.get',
    tool: 'agent_state',
    action: 'get',
    cli: [cli('state', ['root', 'json'], 'get')],
  },
  {
    method: 'state.put',
    tool: 'agent_state',
    action: 'put',
    cli: [cli('state', ['root', 'value', 'create', 'expected-version', 'json'], 'put|cas')],
  },
  {
    method: 'state.list',
    tool: 'agent_state',
    action: 'list',
    cli: [cli('state', ['root', 'prefix', 'limit', 'json'], 'list')],
  },
  {
    method: 'state.delete',
    tool: 'agent_state',
    action: 'delete',
    cli: [cli('state', ['root', 'expected-version', 'json'], 'delete')],
  },
  {
    method: 'runs.create',
    tool: 'agent_run',
    action: 'create',
    cli: [cli('run', ['cwd', 'run-kind', 'kind', 'title', 'meta', 'json'], 'create')],
  },
  {
    method: 'runs.get',
    tool: 'agent_run',
    action: 'get',
    cli: [cli('run', ['root', 'json'], 'get')],
  },
  {
    method: 'runs.list',
    tool: 'agent_run',
    action: 'list',
    cli: [cli('run', ['cwd', 'run-kind', 'kind', 'state', 'limit', 'json'], 'list')],
  },
  { method: 'runs.update', tool: 'agent_run', action: 'update', cli: [] },
  {
    method: 'runs.close',
    tool: 'agent_run',
    action: 'close',
    cli: [cli('run', ['root', 'state', 'json'], 'close')],
  },
];

export const LOCAL_TOOL_CLI_BINDINGS: readonly {
  readonly tool: string;
  readonly cli: readonly CliBinding[];
}[] = [{ tool: 'agent_guide', cli: [cli('guide', ['role', 'json'])] }];

export interface JsonSchemaObject {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, unknown>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
}

function nestedSchema(
  properties: Readonly<Record<string, ParamSpec>>,
  requiredProperties: readonly string[] | undefined,
): Record<string, unknown> {
  return {
    properties: Object.fromEntries(
      Object.entries(properties).map(([key, child]) => [key, schemaForParam(child)]),
    ),
    additionalProperties: false,
    ...(requiredProperties !== undefined ? { required: requiredProperties } : {}),
  };
}

function arraySchema(spec: ParamSpec): Record<string, unknown> {
  const item: Record<string, unknown> = { type: spec.arrayItem ?? 'string' };
  if (spec.itemEnum !== undefined) item['enum'] = spec.itemEnum;
  if (spec.arrayItem === 'object' && spec.properties !== undefined) {
    Object.assign(item, nestedSchema(spec.properties, spec.requiredProperties));
  }
  return { type: 'array', items: item };
}

function schemaForParam(spec: ParamSpec): Record<string, unknown> {
  let schema: Record<string, unknown>;
  if (spec.type === 'json') {
    schema = spec.enum !== undefined ? { enum: spec.enum } : {};
  } else if (spec.type === 'array') {
    schema = arraySchema(spec);
    if (spec.enum !== undefined) schema['enum'] = spec.enum;
  } else if (spec.type === 'object' && spec.properties !== undefined) {
    schema = { type: 'object', ...nestedSchema(spec.properties, spec.requiredProperties) };
    if (spec.enum !== undefined) schema['enum'] = spec.enum;
  } else {
    schema = {
      type: spec.nullable === true ? [spec.type, 'null'] : spec.type,
      ...(spec.enum !== undefined ? { enum: spec.nullable === true ? [...spec.enum, null] : spec.enum } : {}),
    };
  }
  schema['description'] = spec.description;
  return schema;
}

export function buildInputSchema(tool: McpToolSpec): JsonSchemaObject {
  const properties: Record<string, unknown> = {};
  for (const spec of tool.params) properties[spec.name] = schemaForParam(spec);
  const required: string[] = [];
  if (tool.actionParam !== undefined && tool.defaultAction === undefined) required.push(tool.actionParam);
  for (const name of tool.required ?? []) {
    if (!required.includes(name)) required.push(name);
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

export type ToolValidation =
  | { readonly ok: true; readonly action?: string }
  | {
      readonly ok: false;
      readonly code: 'FORBIDDEN_OVERRIDE' | 'INVALID_PARAMS' | 'UNKNOWN_TOOL';
      readonly message: string;
    };

const FORBIDDEN_SET: ReadonlySet<string> = new Set(FORBIDDEN_OVERRIDE_KEYS);
const FORBIDDEN_NORMALIZED: ReadonlySet<string> = new Set([
  ...FORBIDDEN_OVERRIDE_KEYS.map((key) => key.toLowerCase()),
  'authorization',
  'actorclaims',
  'callerclaims',
  'leasetoken',
]);
const MAX_OVERRIDE_DEPTH = 64;

function normalizeOverrideKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

/** Find an actor/claims/token override key at any nesting depth (agent params). */
export function findForbiddenOverrideKey(value: unknown, depth = 0): string | undefined {
  if (depth > MAX_OVERRIDE_DEPTH) return '<max-depth>';
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findForbiddenOverrideKey(item, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isPlainObject(value)) return undefined;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_NORMALIZED.has(normalizeOverrideKey(key))) return key;
    const found = findForbiddenOverrideKey(value[key], depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function matchesArrayItem(item: unknown, spec: ParamSpec): boolean {
  if (spec.arrayItem === 'object') {
    return isPlainObject(item) && nestedObjectMatches(item, spec.properties, spec.requiredProperties);
  }
  if (spec.arrayItem === 'number') return typeof item === 'number';
  if (spec.arrayItem === 'string') return typeof item === 'string';
  return true;
}

function matchesType(value: unknown, spec: ParamSpec): boolean {
  if (spec.type === 'json') return true;
  if (value === null) return spec.nullable === true;
  if (spec.type === 'array') {
    return Array.isArray(value) && value.every((item) => matchesArrayItem(item, spec));
  }
  if (spec.type === 'object') return isPlainObject(value);
  if (spec.type === 'string') return typeof value === 'string';
  if (spec.type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (spec.type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  return typeof value === 'boolean';
}

function nestedObjectMatches(
  value: Record<string, unknown>,
  properties: Readonly<Record<string, ParamSpec>> | undefined,
  required: readonly string[] | undefined,
): boolean {
  if (required !== undefined) {
    for (const key of required) if (!Object.hasOwn(value, key)) return false;
  }
  if (properties === undefined) return true;
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(properties, key)) return false;
  }
  for (const [key, child] of Object.entries(properties)) {
    if (!Object.hasOwn(value, key)) continue;
    if (!matchesType(value[key], child)) return false;
  }
  return true;
}

function validateValue(value: unknown, spec: ParamSpec): string | null {
  if (!matchesType(value, spec)) return `'${spec.name}' has an invalid ${spec.type} value`;
  if (value === null) return null;
  if (spec.enum !== undefined && typeof value === 'string' && !spec.enum.includes(value)) {
    return `'${spec.name}' must be one of: ${spec.enum.join(', ')}`;
  }
  if (Array.isArray(value) && spec.itemEnum !== undefined) {
    for (const item of value) {
      if (typeof item !== 'string' || !spec.itemEnum.includes(item)) {
        return `'${spec.name}' contains an invalid value (expected: ${spec.itemEnum.join(', ')})`;
      }
    }
  }
  if (spec.type === 'object' && isPlainObject(value)) {
    if (!nestedObjectMatches(value, spec.properties, spec.requiredProperties)) {
      return `'${spec.name}' object has invalid or missing fields`;
    }
  }
  return null;
}

function requiredKeys(args: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    if (!Object.hasOwn(args, key) || args[key] === undefined) return key;
  }
  return null;
}

function validateKnownKeys(
  tool: McpToolSpec,
  args: Record<string, unknown>,
  paramByName: ReadonlyMap<string, ParamSpec>,
): ToolValidation | null {
  for (const key of Object.keys(args)) {
    if (FORBIDDEN_SET.has(key)) {
      return {
        ok: false,
        code: 'FORBIDDEN_OVERRIDE',
        message: `tool argument '${key}' cannot override actor identity, authority, or tokens`,
      };
    }
    if (!paramByName.has(key)) {
      return { ok: false, code: 'INVALID_PARAMS', message: `unknown argument '${key}' for ${tool.name}` };
    }
  }
  return null;
}

function validateParamTypes(tool: McpToolSpec, args: Record<string, unknown>): ToolValidation | null {
  for (const spec of tool.params) {
    if (!Object.hasOwn(args, spec.name)) continue;
    const problem = validateValue(args[spec.name], spec);
    if (problem !== null) return { ok: false, code: 'INVALID_PARAMS', message: problem };
  }
  return null;
}

function validateActionInput(tool: McpToolSpec, args: Record<string, unknown>): ToolValidation {
  const rawAction = tool.actionParam !== undefined ? args[tool.actionParam] : undefined;
  const action = typeof rawAction === 'string' ? rawAction : tool.defaultAction;
  if (action === undefined) {
    return {
      ok: false,
      code: 'INVALID_PARAMS',
      message: `missing '${tool.actionParam ?? 'action'}' for ${tool.name}`,
    };
  }
  const branch = tool.actions?.find((candidate) => candidate.action === action);
  if (branch === undefined) {
    return {
      ok: false,
      code: 'INVALID_PARAMS',
      message: `invalid '${tool.actionParam ?? 'action'}' for ${tool.name}`,
    };
  }
  const unexpected = Object.keys(args).find((key) => !branch.allowed.includes(key));
  if (unexpected !== undefined) {
    return {
      ok: false,
      code: 'INVALID_PARAMS',
      message: `argument '${unexpected}' is not allowed for ${tool.name} action '${action}'`,
    };
  }
  const missing = requiredKeys(args, branch.required);
  if (missing !== null) {
    return {
      ok: false,
      code: 'INVALID_PARAMS',
      message: `missing required argument '${missing}' for ${tool.name} action '${action}'`,
    };
  }
  return { ok: true, action };
}

function validateStaticRules(tool: McpToolSpec, args: Record<string, unknown>): ToolValidation {
  const missing = requiredKeys(args, tool.required ?? []);
  if (missing !== null) {
    return {
      ok: false,
      code: 'INVALID_PARAMS',
      message: `missing required argument '${missing}' for ${tool.name}`,
    };
  }
  for (const condition of tool.requiredUnless ?? []) {
    if (args[condition.unlessTrue] === true) continue;
    if (!Object.hasOwn(args, condition.key) || args[condition.key] === undefined) {
      return {
        ok: false,
        code: 'INVALID_PARAMS',
        message: `missing required argument '${condition.key}' for ${tool.name}`,
      };
    }
  }
  for (const group of tool.oneOfRequired ?? []) {
    if (!group.some((key) => Object.hasOwn(args, key) && args[key] !== undefined)) {
      return {
        ok: false,
        code: 'INVALID_PARAMS',
        message: `${tool.name} requires one of: ${group.join(', ')}`,
      };
    }
  }
  return { ok: true };
}

function validateToolInput(tool: McpToolSpec, args: Record<string, unknown>): ToolValidation {
  const paramByName = new Map(tool.params.map((spec) => [spec.name, spec]));
  const known = validateKnownKeys(tool, args, paramByName);
  if (known !== null) return known;
  const typed = validateParamTypes(tool, args);
  if (typed !== null) return typed;
  if (tool.actionParam !== undefined) return validateActionInput(tool, args);
  return validateStaticRules(tool, args);
}

/** Validate tool arguments against the declarative catalog (pure, no I/O). */
export function validateToolArguments(toolName: string, rawArgs: unknown): ToolValidation {
  const tool = toolSpecFor(toolName);
  if (tool === undefined) {
    return { ok: false, code: 'UNKNOWN_TOOL', message: `unknown tool '${toolName}'` };
  }
  if (!isPlainObject(rawArgs)) {
    return { ok: false, code: 'INVALID_PARAMS', message: `${toolName} arguments must be a JSON object` };
  }
  const override =
    tool.family === 'agent'
      ? findForbiddenOverrideKey(rawArgs)
      : Object.keys(rawArgs).find((key) => FORBIDDEN_SET.has(key));
  if (override !== undefined) {
    const label = override === '<max-depth>' ? 'nested parameters (too deep)' : `tool argument '${override}'`;
    return {
      ok: false,
      code: 'FORBIDDEN_OVERRIDE',
      message: `${label} cannot override actor identity, authority, or tokens`,
    };
  }
  return validateToolInput(tool, rawArgs);
}

/** True when any catalog tool schema declares a forbidden actor-override key. */
export function catalogDeclaresForbiddenKey(): string | undefined {
  for (const tool of MCP_TOOL_SPECS) {
    for (const param of tool.params) {
      if (FORBIDDEN_SET.has(param.name)) return `${tool.name}.${param.name}`;
    }
  }
  return undefined;
}

/** Resolve a declared MCP tool spec or throw an internal error. */
export function requireToolSpec(name: string): NonNullable<ReturnType<typeof toolSpecFor>> {
  const spec = toolSpecFor(name);
  if (spec === undefined) throw new McpToolError('INTERNAL_ERROR', `${name} tool spec missing`);
  return spec;
}
