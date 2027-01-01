/**
 * DIRECT — exercises the pure MCP/agent operation catalog
 * (`packages/cli/src/mcp/operations.ts`, `tool-definitions.ts`,
 * `catalog-types.ts`) directly and cross-checks CLI metadata against
 * `packages/cli/src/cli/registry.ts`.
 *
 * State: `lastCase` selects one parity scenario; `caseHolds` records its
 * evaluation.
 * Bounds: fixed catalog arrays and literal argument/schema fixtures; no I/O,
 * network, environment, or process reads.
 * No constraints or symmetry reductions.
 * Properties: broker methods are unique and each has one MCP tool/action
 * binding plus internal ping/port handshake; all 29 expected MCP tools exist with explicit
 * action unions for catalog/run/state/channel/ask; every tool/action route
 * references real catalog params/methods; CLI bindings reference real
 * `dirijen agent` commands/options and cover every command except daemon;
 * actor-override keys never appear in schemas and are rejected by pure
 * validation; every generated schema is JSON-serializable.
 * Exclusions: live `COORD_METHODS` equality (broker dispatch pulls
 * `@dirijen/coordination` → `node:crypto`; the Bun parity test checks the live
 * dispatch table), network/bridge dispatch, and real tool execution.
 *
 * @covers packages/cli/src/mcp/operations.ts
 * @covers packages/cli/src/mcp/tool-definitions.ts
 * @covers packages/cli/src/mcp/catalog-types.ts
 * @covers packages/cli/src/cli/registry.ts
 */

import { AGENT_COMMAND_SPECS } from '../src/cli/registry.ts';
import {
  BROKER_METHOD_BINDINGS,
  BROKER_METHODS,
  buildInputSchema,
  catalogDeclaresForbiddenKey,
  FORBIDDEN_OVERRIDE_KEYS,
  INTERNAL_BROKER_METHODS,
  LOCAL_TOOL_CLI_BINDINGS,
  MCP_TOOL_SPECS,
  toolSpecFor,
  validateToolArguments,
} from '../src/mcp/operations.ts';

type CaseId =
  | 'broker_method_coverage'
  | 'tool_inventory_and_action_unions'
  | 'tool_action_routes'
  | 'cli_metadata_parity'
  | 'forbidden_override_keys'
  | 'schema_serializable';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const EXPECTED_TOOLS = [
  'agent_guide',
  'agent_catalog',
  'agent_catalog_set',
  'agent_catalog_remove',
  'agent_spawn',
  'agent_attach',
  'agent_cancel',
  'agent_progress',
  'agent_report',
  'agent_delegate',
  'agent_status',
  'agent_send',
  'agent_ask',
  'agent_reply',
  'agent_inbox',
  'agent_channel',
  'agent_diff',
  'agent_integrate',
  'agent_wait',
  'agent_events',
  'agent_event_emit',
  'agent_state',
  'agent_run',
  'recall_search',
  'recall_view',
  'recall_sessions',
  'plugin_guide',
  'plugin_execute',
  'skill_load',
] as const;

const uniqueStrings = (values: readonly string[]): boolean => {
  const seen: string[] = [];
  for (const value of values) {
    if (seen.includes(value)) return false;
    seen.push(value);
  }
  return true;
};

const hasExpectedAction = (toolName: string, actionParam: string, expected: readonly string[]): boolean => {
  const spec = toolSpecFor(toolName);
  if (spec === undefined || spec.actionParam !== actionParam) return false;
  const actions = spec.actions ?? [];
  if (actions.length !== expected.length) return false;
  for (const action of expected) {
    if (!actions.some((candidate) => candidate.action === action)) return false;
  }
  const param = spec.params.find((candidate) => candidate.name === actionParam);
  if (param === undefined || param.enum === undefined) return false;
  if (param.enum.length !== expected.length) return false;
  return expected.every((action) => param.enum?.includes(action) === true);
};

const checkBrokerCoverage = (): boolean => {
  if (!uniqueStrings(BROKER_METHODS)) return false;
  if (!uniqueStrings(INTERNAL_BROKER_METHODS)) return false;
  if (INTERNAL_BROKER_METHODS.length !== 2) return false;
  if (INTERNAL_BROKER_METHODS[0] !== 'ping' || INTERNAL_BROKER_METHODS[1] !== 'coord.hello') return false;
  if (
    INTERNAL_BROKER_METHODS.some((internal) => BROKER_METHODS.some((method) => String(method) === internal))
  ) {
    return false;
  }
  if (BROKER_METHOD_BINDINGS.length !== BROKER_METHODS.length) return false;
  for (const method of BROKER_METHODS) {
    const bindings = BROKER_METHOD_BINDINGS.filter((binding) => binding.method === method);
    if (bindings.length !== 1) return false;
  }
  for (const binding of BROKER_METHOD_BINDINGS) {
    if (!BROKER_METHODS.includes(binding.method)) return false;
    if (toolSpecFor(binding.tool) === undefined) return false;
    if (binding.action !== undefined) {
      const tool = toolSpecFor(binding.tool);
      if (tool?.actions?.some((action) => action.action === binding.action) !== true) return false;
    }
    for (const route of binding.routes ?? []) {
      const tool = toolSpecFor(route.tool);
      if (tool === undefined) return false;
      if (
        route.action !== undefined &&
        tool.actions?.some((action) => action.action === route.action) !== true
      ) {
        return false;
      }
    }
  }
  return true;
};

const checkToolInventory = (): boolean => {
  if (MCP_TOOL_SPECS.length !== EXPECTED_TOOLS.length) return false;
  const names = MCP_TOOL_SPECS.map((tool) => tool.name);
  if (!uniqueStrings(names)) return false;
  for (const expected of EXPECTED_TOOLS) {
    if (!names.includes(expected)) return false;
  }
  if (!hasExpectedAction('agent_catalog', 'action', ['list', 'get', 'recommend', 'discover'])) {
    return false;
  }
  if (!hasExpectedAction('agent_run', 'action', ['create', 'get', 'list', 'update', 'close'])) {
    return false;
  }
  if (!hasExpectedAction('agent_state', 'action', ['get', 'put', 'list', 'delete'])) return false;
  if (!hasExpectedAction('agent_channel', 'action', ['post', 'read'])) return false;
  return hasExpectedAction('agent_ask', 'kind', ['question', 'escalation']);
};

const checkToolRoutes = (): boolean => {
  for (const tool of MCP_TOOL_SPECS) {
    const paramNames = tool.params.map((param) => param.name);
    if (!uniqueStrings(paramNames)) return false;
    for (const action of tool.actions ?? []) {
      if (!BROKER_METHODS.includes(action.method)) return false;
      for (const key of action.allowed) {
        if (!paramNames.includes(key)) return false;
      }
      for (const key of action.required) {
        if (!action.allowed.includes(key)) return false;
        if (!paramNames.includes(key)) return false;
      }
    }
    if (tool.actionParam !== undefined) {
      if (!paramNames.includes(tool.actionParam)) return false;
      if (!Array.isArray(tool.actions) || tool.actions.length === 0) return false;
    }
    for (const key of tool.required ?? []) {
      if (!paramNames.includes(key)) return false;
    }
    for (const condition of tool.requiredUnless ?? []) {
      if (!paramNames.includes(condition.key) || !paramNames.includes(condition.unlessTrue)) {
        return false;
      }
    }
    for (const group of tool.oneOfRequired ?? []) {
      for (const key of group) if (!paramNames.includes(key)) return false;
    }
  }
  return true;
};

const specForCommand = (command: string) => AGENT_COMMAND_SPECS.find((spec) => spec.name === command);

const checkCliMetadata = (): boolean => {
  const covered: string[] = [];
  const allBindings = [
    ...BROKER_METHOD_BINDINGS.flatMap((binding) => binding.cli),
    ...LOCAL_TOOL_CLI_BINDINGS.flatMap((binding) => binding.cli),
  ];
  for (const binding of allBindings) {
    const spec = specForCommand(binding.command);
    if (spec === undefined) return false;
    const optionNames = spec.options.map((option) => option.name);
    for (const flag of binding.flags) {
      if (flag !== 'json' && !optionNames.includes(flag)) return false;
    }
    if (!covered.includes(binding.command)) covered.push(binding.command);
  }
  for (const spec of AGENT_COMMAND_SPECS) {
    if (spec.name === 'daemon') continue;
    if (!covered.includes(spec.name)) return false;
  }
  return true;
};

const checkForbiddenKeys = (): boolean => {
  if (catalogDeclaresForbiddenKey() !== undefined) return false;
  for (const tool of MCP_TOOL_SPECS) {
    const schema = buildInputSchema(tool);
    if (FORBIDDEN_OVERRIDE_KEYS.some((key) => Object.hasOwn(schema.properties, key))) {
      return false;
    }
  }
  for (const key of FORBIDDEN_OVERRIDE_KEYS) {
    const args: Record<string, unknown> = { to: 'impl', body: 'work' };
    args[key] = 'spoof';
    const result = validateToolArguments('agent_send', args);
    if (result.ok !== false || result.code !== 'FORBIDDEN_OVERRIDE') return false;
  }
  return true;
};

const checkSchemas = (): boolean => {
  for (const tool of MCP_TOOL_SPECS) {
    let serialized = '';
    try {
      serialized = JSON.stringify(buildInputSchema(tool));
    } catch {
      return false;
    }
    if (typeof serialized !== 'string' || serialized.length < 2) return false;
    if (buildInputSchema(tool).type !== 'object') return false;
  }
  if (validateToolArguments('agent_catalog', { action: 'get', id: 'profile-a' }).ok !== true) {
    return false;
  }
  if (validateToolArguments('agent_catalog', { action: 'get' }).ok !== false) return false;
  if (validateToolArguments('agent_state', { action: 'put', key: 'k', value: null }).ok !== true) {
    return false;
  }
  return validateToolArguments('agent_reply', { messageId: 'm1' }).ok === false;
};

const evaluate = (id: CaseId): boolean => {
  if (id === 'broker_method_coverage') return checkBrokerCoverage();
  if (id === 'tool_inventory_and_action_unions') return checkToolInventory();
  if (id === 'tool_action_routes') return checkToolRoutes();
  if (id === 'cli_metadata_parity') return checkCliMetadata();
  if (id === 'forbidden_override_keys') return checkForbiddenKeys();
  if (id === 'schema_serializable') return checkSchemas();
  return false;
};

export const checkAgentMcpParityCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const agentMcpParityHolds = () => lastCase === 'none' || caseHolds;
