/**
 * T-01 parity: the declarative MCP/CLI operation catalog covers every broker
 * method exactly once, every action/route resolves to a real tool spec, CLI
 * bindings reference live `dirijen agent` commands/flags, and actor-override
 * keys are forbidden by schema validation.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COORD_METHODS } from '@dirijen/coordination';
import { AGENT_COMMAND_NAMES, AGENT_COMMAND_SPECS } from '../src/cli/registry.ts';
import {
  BROKER_METHOD_BINDINGS,
  BROKER_METHODS,
  buildInputSchema,
  type CliBinding,
  catalogDeclaresForbiddenKey,
  FORBIDDEN_OVERRIDE_KEYS,
  INTERNAL_BROKER_METHODS,
  LOCAL_TOOL_CLI_BINDINGS,
  MCP_TOOL_SPECS,
  toolSpecFor,
  validateToolArguments,
} from '../src/mcp/operations.ts';

const commandByName = new Map<string, (typeof AGENT_COMMAND_SPECS)[number]>(
  AGENT_COMMAND_SPECS.map((spec) => [spec.name, spec]),
);

function allCliBindings(): readonly (CliBinding & { readonly source: string })[] {
  const bindings: (CliBinding & { readonly source: string })[] = [];
  for (const binding of BROKER_METHOD_BINDINGS) {
    for (const entry of binding.cli) bindings.push({ ...entry, source: binding.method });
  }
  for (const local of LOCAL_TOOL_CLI_BINDINGS) {
    for (const entry of local.cli) bindings.push({ ...entry, source: local.tool });
  }
  return bindings;
}

test('catalog covers every live broker method exactly once (liveness and port handshake are internal)', () => {
  const liveMethods = Object.keys(COORD_METHODS).sort();
  const mapped = [...BROKER_METHODS].sort();
  assert.equal(new Set(mapped).size, mapped.length, 'mapped methods must be unique');
  assert.deepEqual(
    [...mapped, ...INTERNAL_BROKER_METHODS].sort(),
    liveMethods,
    'catalog methods + internal liveness methods must equal COORD_METHODS keys',
  );
  for (const internal of INTERNAL_BROKER_METHODS) {
    assert.ok(Object.hasOwn(COORD_METHODS, internal));
    assert.ok(!mapped.includes(internal as never));
  }
  assert.equal(BROKER_METHOD_BINDINGS.length, BROKER_METHODS.length);
  const primary = BROKER_METHOD_BINDINGS.map((binding) => binding.method).sort();
  assert.deepEqual(primary, mapped, 'each broker method must have exactly one primary binding');
});

test('every tool/action route and binding references real catalog entries', () => {
  for (const binding of BROKER_METHOD_BINDINGS) {
    const tool = toolSpecFor(binding.tool);
    assert.ok(tool, `binding ${binding.method} references unknown tool ${binding.tool}`);
    if (binding.action !== undefined) {
      assert.ok(
        tool.actions?.some((action) => action.action === binding.action),
        `binding ${binding.method} references missing action ${binding.tool}.${binding.action}`,
      );
    } else if (tool.actionParam !== undefined && tool.defaultAction === undefined) {
      assert.fail(`binding ${binding.method} needs an action for ${binding.tool}`);
    }
    for (const route of binding.routes ?? []) {
      const routeTool = toolSpecFor(route.tool);
      assert.ok(routeTool, `route ${binding.method} references unknown tool ${route.tool}`);
      if (route.action !== undefined) {
        assert.ok(
          routeTool.actions?.some((action) => action.action === route.action),
          `route ${binding.method} references missing action ${route.tool}.${route.action}`,
        );
      }
    }
  }
  for (const tool of MCP_TOOL_SPECS) {
    const actionNames = new Set<string>();
    for (const action of tool.actions ?? []) {
      assert.ok(!actionNames.has(action.action), `duplicate action ${tool.name}.${action.action}`);
      actionNames.add(action.action);
      assert.ok(
        BROKER_METHODS.includes(action.method),
        `action ${tool.name}.${action.action} uses unknown method ${action.method}`,
      );
      const paramNames = new Set(tool.params.map((param) => param.name));
      for (const key of [...action.allowed, ...action.required]) {
        assert.ok(paramNames.has(key), `${tool.name}.${action.action} references unknown param ${key}`);
      }
      for (const required of action.required) {
        assert.ok(
          action.allowed.includes(required),
          `${tool.name}.${action.action} required ${required} not allowed`,
        );
      }
    }
    if (tool.actionParam !== undefined) {
      assert.ok(tool.actions !== undefined && tool.actions.length > 0);
      assert.ok(tool.params.some((param) => param.name === tool.actionParam));
    }
  }
});

test('CLI agent command metadata exists and covers every agent command except daemon', () => {
  const bindings = allCliBindings();
  const coveredCommands = new Set<string>();
  for (const binding of bindings) {
    assert.ok(
      AGENT_COMMAND_NAMES.includes(binding.command as never),
      `unknown CLI command ${binding.command}`,
    );
    const spec = commandByName.get(binding.command);
    assert.ok(spec, `missing spec for ${binding.command}`);
    const optionNames = new Set(spec.options.map((option) => option.name));
    for (const flag of binding.flags) {
      assert.ok(
        optionNames.has(flag) || flag === 'json',
        `${binding.source} references unknown flag --${flag} for agent ${binding.command}`,
      );
    }
    coveredCommands.add(binding.command);
  }
  const expected = AGENT_COMMAND_NAMES.filter((name) => name !== 'daemon');
  for (const name of expected) {
    assert.ok(coveredCommands.has(name), `no catalog CLI binding covers agent ${name}`);
  }
});

test('actor override keys never appear in schemas and are rejected by validation', () => {
  assert.equal(catalogDeclaresForbiddenKey(), undefined);
  for (const tool of MCP_TOOL_SPECS) {
    const schema = buildInputSchema(tool);
    const serialized = JSON.stringify(schema);
    assert.equal(typeof serialized, 'string');
    for (const key of FORBIDDEN_OVERRIDE_KEYS) {
      assert.ok(!Object.hasOwn(schema.properties, key), `${tool.name} schema declares ${key}`);
    }
  }
  for (const key of FORBIDDEN_OVERRIDE_KEYS) {
    const result = validateToolArguments('agent_send', {
      to: 'impl',
      body: 'do the thing',
      [key]: 'spoof',
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, 'FORBIDDEN_OVERRIDE');
      assert.match(result.message, new RegExp(key));
    }
  }
});

test('action unions and required arguments validate explicitly', () => {
  const catalog = toolSpecFor('agent_catalog');
  assert.ok(catalog);
  const schema = buildInputSchema(catalog) as { properties: Record<string, { enum?: string[] }> };
  assert.deepEqual(schema.properties['action']?.enum, ['list', 'get', 'recommend', 'discover']);

  const run = toolSpecFor('agent_run');
  assert.ok(run);
  const runSchema = buildInputSchema(run) as { properties: Record<string, { enum?: string[] }> };
  assert.deepEqual(runSchema.properties['action']?.enum, ['create', 'get', 'list', 'update', 'close']);

  const state = toolSpecFor('agent_state');
  assert.ok(state);
  const stateSchema = buildInputSchema(state) as { properties: Record<string, { enum?: string[] }> };
  assert.deepEqual(stateSchema.properties['action']?.enum, ['get', 'put', 'list', 'delete']);

  const channel = toolSpecFor('agent_channel');
  assert.ok(channel);
  const channelSchema = buildInputSchema(channel) as { properties: Record<string, { enum?: string[] }> };
  assert.deepEqual(channelSchema.properties['action']?.enum, ['post', 'read']);

  const ask = toolSpecFor('agent_ask');
  assert.ok(ask);
  const askSchema = buildInputSchema(ask) as { properties: Record<string, { enum?: string[] }> };
  assert.deepEqual(askSchema.properties['kind']?.enum, ['question', 'escalation']);

  assert.equal(validateToolArguments('agent_catalog', { action: 'list' }).ok, true);
  assert.equal(validateToolArguments('agent_catalog', { action: 'get' }).ok, false);
  assert.equal(
    validateToolArguments('agent_catalog', { action: 'get', id: 'p1', capabilities: ['x'] }).ok,
    false,
  );
  assert.equal(validateToolArguments('agent_state', { action: 'put', key: 'k', value: null }).ok, true);
  assert.equal(validateToolArguments('agent_state', { action: 'get', key: 'k', value: 1 }).ok, false);
  assert.equal(validateToolArguments('agent_reply', { messageId: 'm1' }).ok, false);
  assert.equal(validateToolArguments('agent_reply', { messageId: 'm1', option: 'yes' }).ok, true);
  assert.equal(
    validateToolArguments('agent_spawn', { cwd: '/workspace', role: 'Impl', deferPrompt: true }).ok,
    true,
  );
  assert.equal(validateToolArguments('agent_spawn', { cwd: '/workspace', role: 'Impl' }).ok, false);
});
