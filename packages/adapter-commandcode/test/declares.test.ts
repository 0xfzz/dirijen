/**
 * What the Command Code wrapper declares: package/manifest identity, model,
 * auth, mode and capability mappings all live in its own spec.
 */
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { test } from 'node:test';
import { acpCapabilities } from '@dirijen/acp';
import { permissionModesFrom } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import {
  COMMAND_CODE_MODE_MAP,
  commandCodeAcpSpec,
  commandCodeCompactFromTurn,
  commandCodePermissionFields,
  commandCodeSessionCurrentModel,
  commandCodeSessionModelId,
  commandCodeSessionModelList,
  commandCodeSessionModelName,
  parseCommandCodeAuthStatus,
  parseCommandCodeModels,
} from '../src/commandcode.ts';
import commandCode, { commandCodeAcpSpecFor, createAdapter, createCommandCodeAdapter } from '../src/index.ts';

const packageRoot = new URL('../', import.meta.url).pathname;

test('manifest and package identity agree with the adapter spec', async () => {
  const manifest = JSON.parse(await readFile(`${packageRoot}dirijen.adapter.json`, 'utf8')) as Record<
    string,
    unknown
  >;
  const pkg = JSON.parse(await readFile(`${packageRoot}package.json`, 'utf8')) as Record<string, unknown>;
  assert.equal(manifest['id'], 'commandcode');
  assert.equal(manifest['displayName'], 'Command Code');
  assert.equal(manifest['contractVersion'], 2);
  assert.equal(manifest['entry'], './src/index.ts');
  assert.equal(pkg['name'], '@dirijen/adapter-commandcode');
  assert.equal(commandCodeAcpSpec.id, manifest['id']);
  assert.equal(commandCodeAcpSpec.name, manifest['displayName']);
  await stat(`${packageRoot}assets/icon-light.svg`);
  await stat(`${packageRoot}assets/icon-dark.svg`);
});

test('capabilities — ACP carries MCP, images, commands, cancel, effort, config, compact and models', () => {
  const caps = acpCapabilities(commandCodeAcpSpec);
  assert.equal(caps.streaming, true);
  assert.equal(caps.resume, true);
  assert.equal(caps.mcp, true);
  assert.equal(caps.images, true);
  assert.equal(caps.commands, true);
  assert.equal(caps.cancel, true);
  assert.equal(caps.compact, true);
  assert.equal(caps.effort, true);
  assert.equal(caps.config, true);
  assert.equal(caps.modes, true);
  assert.equal(caps.fork, false);
  assert.equal(caps.structuredOutput, false);
  assert.equal(caps.rollback, undefined);
  assert.equal(caps.shell, undefined);
  assert.equal(caps.tasks, undefined);
  assert.equal(commandCodeAcpSpec.fork, undefined);
  assert.equal(commandCodeAcpSpec.models?.set?.method, 'session/set_config_option');
});

test('modes — canonical ids translate to Command Code ACP mode ids', () => {
  assert.deepEqual(COMMAND_CODE_MODE_MAP, {
    ask: 'default',
    'accept-edits': 'auto-accept',
    plan: 'plan',
    bypass: 'bypass',
    'dont-ask': 'dont-ask',
  });
  assert.deepEqual(
    permissionModesFrom(commandCodeAcpSpec.permissions?.modes).map((mode) => mode.id),
    ['ask', 'accept-edits', 'plan', 'bypass', 'dont-ask'],
  );
  assert.deepEqual(commandCodeAcpSpec.modes?.set?.params({ session: 'ses-1', mode: 'auto-accept' }), {
    sessionId: 'ses-1',
    modeId: 'auto-accept',
  });
});

test('models — session handshake, list parser and config-option setter', () => {
  const result = {
    models: {
      currentModelId: 'acme/model-one',
      availableModels: [
        { modelId: 'acme/model-one', name: 'Model One' },
        { modelId: 'acme/model-two', name: 'Model Two' },
      ],
    },
  };
  assert.deepEqual(commandCodeSessionModelList(result), result.models.availableModels);
  assert.equal(commandCodeSessionModelId(result.models.availableModels[0]), 'acme/model-one');
  assert.equal(commandCodeSessionModelName(result.models.availableModels[1]), 'Model Two');
  assert.equal(commandCodeSessionCurrentModel(result), 'acme/model-one');

  const fallback = {
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: 'acme/fallback',
        options: [{ value: 'acme/fallback', name: 'Fallback' }],
      },
    ],
  };
  assert.deepEqual(commandCodeSessionModelList(fallback), fallback.configOptions[0]?.options);
  assert.equal(commandCodeSessionModelId({ value: 'acme/fallback', name: 'Fallback' }), 'acme/fallback');
  assert.equal(commandCodeSessionCurrentModel(fallback), 'acme/fallback');
  assert.deepEqual(commandCodeAcpSpec.models?.set?.params({ session: 'ses-1', model: 'acme/model-two' }), {
    sessionId: 'ses-1',
    configId: 'model',
    value: 'acme/model-two',
  });

  const parsed = parseCommandCodeModels(
    [
      'Available models  ·  2 models',
      '',
      'Open Source',
      '',
      'acme/model-one       Synthetic default description (default)',
      'acme/model-two       Synthetic second model',
      '',
    ].join('\n'),
  );
  assert.deepEqual(parsed, [{ id: 'acme/model-one', default: true }, { id: 'acme/model-two' }]);
  assert.deepEqual(parseCommandCodeModels(''), []);
  assert.deepEqual(parseCommandCodeModels('header only\n\ndescription only'), []);
});

test('auth — env/api-key, auth file and status JSON shapes parse into AuthState', () => {
  assert.equal(parseCommandCodeAuthStatus({ stdout: '', stderr: '', exitCode: 0 }), null);
  assert.equal(parseCommandCodeAuthStatus({ stdout: 'not json', stderr: '', exitCode: 0 }), null);
  assert.deepEqual(
    parseCommandCodeAuthStatus({ stdout: '{"authenticated":false}', stderr: '', exitCode: 0 }),
    {
      state: 'unauthenticated',
      reason: 'Not signed in to Command Code',
    },
  );
  assert.deepEqual(
    parseCommandCodeAuthStatus({
      stdout: '{"authenticated":true,"source":"$COMMAND_CODE_API_KEY","userName":"example-user"}',
      stderr: '',
      exitCode: 0,
    }),
    {
      state: 'authenticated',
      mode: 'api-key',
      account: 'example-user',
      provider: 'source:$COMMAND_CODE_API_KEY',
    },
  );
  assert.deepEqual(
    parseCommandCodeAuthStatus({
      stdout: '{"state":"authenticated","user":{"userName":"example-user"}}',
      stderr: '',
      exitCode: 0,
    }),
    { state: 'authenticated', mode: 'oauth-personal', account: 'example-user' },
  );
  assert.equal(
    commandCodeAcpSpec.probe.auth?.kind === 'anyOf' &&
      commandCodeAcpSpec.probe.auth.checks.some(
        (check) => check.kind === 'env' && check.names?.includes('COMMAND_CODE_API_KEY') === true,
      ),
    true,
  );
});

test('custom binary threads through launch argv, probe and login', () => {
  const spec = commandCodeAcpSpecFor({ binary: '/opt/command-code', extraArgs: ['--no-auto-update'] });
  assert.deepEqual(spec.argv, ['/opt/command-code', 'acp', '--no-auto-update']);
  assert.equal(spec.probe.binary, '/opt/command-code');
  assert.deepEqual(spec.login?.argv, ['/opt/command-code', 'login']);
});

test('factory returns a ready adapter without touching the real CLI', () => {
  assert.equal(commandCode.id, 'commandcode');
  assert.equal(typeof commandCode.run, 'function');
  assert.equal(commandCode.auth.orchestratorConsumerOAuth, 'allowed');
  assert.equal(createCommandCodeAdapter({ ctx: createCtx() }).id, 'commandcode');
  assert.equal(createAdapter({ binary: '/tmp/fake-command-code' }).id, 'commandcode');
});

test('permission field accessors read Command Code tool-call fields', () => {
  const toolCall = {
    title: 'Shell: ls',
    rawInput: { command: 'ls' },
    locations: [{ path: '/workspace' }],
  };
  assert.equal(commandCodePermissionFields.detail(toolCall), 'Shell: ls');
  assert.equal(commandCodePermissionFields.command(toolCall), 'ls');
  assert.equal(commandCodePermissionFields.path(toolCall), '/workspace');
  assert.equal(commandCodePermissionFields.command({ rawInput: { cmd: 'pwd' } }), 'pwd');
});

test('compact synthesis maps clean turns, failures and usage', () => {
  assert.deepEqual(commandCodeCompactFromTurn({ stopReason: 'end_turn', hadError: false, text: '' }), [
    { type: 'compaction', status: 'completed' },
  ]);
  assert.deepEqual(
    commandCodeCompactFromTurn({
      stopReason: 'end_turn',
      hadError: false,
      text: 'Compacted',
      usageUpdate: { contextTokens: 120, contextWindow: 1000 },
      turnUsage: { inputTokens: 500, outputTokens: 0 },
    }),
    [
      { type: 'compaction', status: 'completed', tokensBefore: 500, tokensAfter: 120 },
      { type: 'usage', contextTokens: 120, contextWindow: 1000 },
    ],
  );
  assert.deepEqual(commandCodeCompactFromTurn({ stopReason: 'cancelled', hadError: false, text: '' }), [
    { type: 'compaction', status: 'failed' },
  ]);
  assert.deepEqual(commandCodeCompactFromTurn({ stopReason: 'end_turn', hadError: true, text: '' }), [
    { type: 'compaction', status: 'failed' },
  ]);
});
