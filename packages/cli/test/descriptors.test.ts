/**
 * Descriptor registry invariants: one descriptor per command drives parsing,
 * generated help, dispatch, and read-only adapter policy; adding a descriptor
 * needs no parser/help-table edits; unknown flags fail loudly; README matches.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AGENT_HELP, renderAgentHelp } from '../src/cli/agent/help.ts';
import { parseArgs } from '../src/cli/args.ts';
import { COMMAND_DESCRIPTORS, COMMANDS, HELP } from '../src/cli/commands.ts';
import { renderCliHelp } from '../src/cli/help-text.ts';
import {
  AGENT_COMMAND_NAMES,
  AGENT_COMMAND_SPECS,
  agentDispatchDecision,
  buildCommandTable,
  CLI_COMMAND_NAMES,
  CLI_COMMAND_SPECS,
  type CommandDescriptor,
  type CommandSpec,
  commandSpecFor,
  lookupCommand,
  mergeOptions,
  needsAdaptersFor,
  runtimePolicyFor,
} from '../src/cli/registry.ts';

test('descriptors drive names, help, dispatch, and read-only adapter policy', () => {
  assert.deepEqual(
    CLI_COMMAND_NAMES,
    CLI_COMMAND_SPECS.map((spec) => spec.name),
  );
  assert.deepEqual(
    AGENT_COMMAND_NAMES,
    AGENT_COMMAND_SPECS.map((spec) => spec.name),
  );
  assert.deepEqual(
    COMMAND_DESCRIPTORS.map((descriptor) => descriptor.name),
    [...CLI_COMMAND_NAMES],
  );

  assert.equal(HELP, renderCliHelp(CLI_COMMAND_SPECS));
  const cliSpecs: readonly CommandSpec[] = CLI_COMMAND_SPECS;
  for (const spec of cliSpecs) {
    assert.ok(HELP.includes(`dirijen ${spec.name}`), `help missing command ${spec.name}`);
    if (spec.help.showOptions !== false) {
      for (const option of spec.options) {
        assert.ok(HELP.includes(`--${option.name}`), `help missing --${option.name} for ${spec.name}`);
      }
    }
  }
  assert.equal(AGENT_HELP, renderAgentHelp(AGENT_COMMAND_SPECS));
  for (const spec of AGENT_COMMAND_SPECS) {
    assert.ok(AGENT_HELP.includes(`dirijen agent ${spec.name}`), `agent help missing ${spec.name}`);
    for (const option of spec.options) {
      assert.ok(
        AGENT_HELP.includes(`--${option.name}`),
        `agent help missing --${option.name} for ${spec.name}`,
      );
    }
  }

  for (const descriptor of COMMAND_DESCRIPTORS) {
    assert.equal(COMMANDS[descriptor.name], descriptor.run);
  }
  for (const name of CLI_COMMAND_NAMES) {
    const spec = commandSpecFor(name);
    assert.ok(spec);
    if (spec.readOnly === true) {
      assert.ok(['attention', 'read', 'recall', 'sessions'].includes(name));
    }
  }
  assert.deepEqual(
    cliSpecs.filter((spec) => spec.readOnly === true).map((spec) => spec.name),
    ['sessions', 'recall', 'read', 'attention'],
  );

  const sessions = commandSpecFor('sessions');
  assert.ok(sessions);
  assert.equal(needsAdaptersFor(sessions, parseArgs(['sessions'])), false);
  assert.equal(needsAdaptersFor(sessions, parseArgs(['sessions', 'search', 'q'])), true);
  assert.deepEqual(runtimePolicyFor(sessions, parseArgs(['sessions', 'search', 'q'])), {
    readOnly: true,
    needsAdapters: true,
  });
  assert.deepEqual(runtimePolicyFor(commandSpecFor('attention') as CommandSpec, parseArgs(['attention'])), {
    readOnly: true,
    needsAdapters: false,
  });
  assert.equal(needsAdaptersFor(commandSpecFor('recall') as CommandSpec, parseArgs(['recall', 'q'])), true);
  assert.equal(needsAdaptersFor(commandSpecFor('attention') as CommandSpec, parseArgs(['attention'])), false);
  const agent = commandSpecFor('agent');
  assert.ok(agent);
  assert.equal(needsAdaptersFor(agent, parseArgs(['agent', 'events'])), false);
  assert.equal(needsAdaptersFor(agent, parseArgs(['agent', 'daemon'])), true);
});

test('README command list matches the CLI descriptors', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const section = readme.split('## CLI commands')[1]?.split('## ')[0] ?? '';
  const listed = [...section.matchAll(/^\| `dirijen ([a-z][a-z0-9-]*)/gm)].map((match) => match[1] ?? '');
  assert.ok(listed.length > 0, 'README CLI commands table must list commands');
  for (const command of listed) {
    assert.ok(
      (CLI_COMMAND_NAMES as readonly string[]).includes(command),
      `README lists undocumented command '${command}'`,
    );
  }
  for (const name of CLI_COMMAND_NAMES) {
    assert.ok(section.includes(`dirijen ${name}`), `README missing command '${name}'`);
  }
});

test('unknown and cross-command flags fail with a clear error naming the flag', () => {
  assert.equal(parseArgs([]).command, 'help');
  assert.equal(parseArgs(['--help']).command, 'help');
  assert.equal(parseArgs(['sessions', '--help']).has('help'), true);
  assert.equal(parseArgs(['agent', '--help']).has('help'), true);
  assert.equal(parseArgs(['agent', 'events', '--help']).has('help'), true);
  assert.throws(() => parseArgs(['--bogus']), /unknown flag '--bogus' \(see dirijen --help\)/);
  assert.throws(
    () => parseArgs(['recall', 'q', '--bogus', 'x']),
    /unknown flag '--bogus' for 'dirijen recall'/,
  );
  assert.throws(
    () => parseArgs(['models', '--cwd', '/workspace']),
    /unknown flag '--cwd' for 'dirijen models'/,
  );
  assert.throws(
    () => parseArgs(['agent', 'events', '--outcome', 'succeeded']),
    /unknown flag '--outcome' for 'dirijen agent events'/,
  );
  assert.throws(
    () => parseArgs(['agent', 'events', '--bogus']),
    /unknown flag '--bogus' for 'dirijen agent'/,
  );
  assert.throws(
    () => parseArgs(['models', '--json=1']),
    /flag '--json' does not take a value for 'dirijen models'/,
  );
  assert.throws(
    () => parseArgs(['run', 'a', 'p', '--model', '--json']),
    /flag '--model' requires a value for 'dirijen run'/,
  );
  // Negative values still parse as string values, so command validation owns their range.
  assert.equal(parseArgs(['recall', 'q', '--limit', '-1']).flag('limit'), '-1');
});

test('a new command descriptor adds command, options, help, policy, and dispatch without table edits', async () => {
  let dispatched = false;
  const greet: CommandDescriptor<(ctx: unknown) => Promise<void>> = {
    name: 'greet',
    help: { usage: 'greet <name>', summary: 'say hello' },
    options: [
      { name: 'loud', type: 'boolean', description: 'shout the greeting' },
      { name: 'greeting', type: 'string', value: '<text>', description: 'greeting text' },
    ],
    needsAdapters: false,
    readOnly: true,
    run: async () => {
      dispatched = true;
    },
  };
  const specs = [...CLI_COMMAND_SPECS, greet];
  const args = parseArgs(['greet', '--loud', '--greeting=hi', 'world'], { commands: specs });
  assert.equal(args.command, 'greet');
  assert.equal(args.has('loud'), true);
  assert.equal(args.flag('greeting'), 'hi');
  assert.equal(args.positional(0), 'world');
  assert.equal(needsAdaptersFor(greet, args), false);
  assert.equal(greet.readOnly, true);

  const help = renderCliHelp(specs);
  assert.match(help, /dirijen greet <name>\s+say hello/);
  assert.match(help, /--loud/);
  assert.match(help, /--greeting <text>/);

  const table = buildCommandTable([...COMMAND_DESCRIPTORS, greet]);
  const descriptor = lookupCommand(table, 'greet');
  assert.equal(descriptor, greet.run);
  await descriptor?.(undefined);
  assert.equal(dispatched, true);
  assert.equal(lookupCommand(table, 'constructor'), undefined);
});

test('a new agent subcommand descriptor adds options, help, and dispatch without table edits', () => {
  const customSub: CommandSpec = {
    name: 'ping',
    help: { usage: 'agent ping', summary: 'ping the coordination host' },
    options: [
      { name: 'state-dir', type: 'string', value: '<dir>' },
      { name: 'json', type: 'boolean' },
      { name: 'count', type: 'string', value: '<n>' },
    ],
    needsAdapters: false,
  };
  const agentSpec = commandSpecFor('agent');
  assert.ok(agentSpec);
  const customAgent: CommandSpec = {
    ...agentSpec,
    options: mergeOptions(agentSpec.options, customSub.options),
    subcommands: [...AGENT_COMMAND_SPECS, customSub],
  };
  const commands = CLI_COMMAND_SPECS.map((spec) => (spec.name === 'agent' ? customAgent : spec));
  const args = parseArgs(['agent', '--state-dir', '/state', 'ping', '--count', '3', '--json'], {
    commands,
  });
  assert.equal(args.command, 'agent');
  assert.equal(args.positional(0), 'ping');
  assert.equal(args.flag('state-dir'), '/state');
  assert.equal(args.flag('count'), '3');
  assert.equal(args.has('json'), true);

  const customAgentSpecs = [...AGENT_COMMAND_SPECS, customSub];
  assert.match(renderAgentHelp(customAgentSpecs), /dirijen agent ping/);
  assert.match(renderAgentHelp(customAgentSpecs), /--count <n>/);
  assert.equal(agentDispatchDecision('ping', customAgentSpecs), 'run');
});
