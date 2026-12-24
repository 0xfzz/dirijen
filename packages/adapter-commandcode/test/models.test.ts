/** Model, effort, mode and config-option mappings for Command Code's ACP shape. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  configOptionsFromAcp,
  eventsFromUpdate,
  modelsFromHandshakeSpec,
  thoughtConfigOption,
} from '@dirijen/acp';
import {
  commandCodeAcpSpec,
  commandCodeConfigOptionMarker,
  commandCodeSessionModelId,
  parseCommandCodeModels,
} from '../src/commandcode.ts';
import {
  applyCommandCodeCatalogNames,
  parseCommandCodeCatalogNames,
  readCommandCodeCatalogNames,
} from '../src/commandcode-models.ts';

const sessionResult = {
  sessionId: 'ses-cc-1',
  modes: {
    currentModeId: 'default',
    availableModes: [
      { id: 'default', name: 'Standard' },
      { id: 'auto-accept', name: 'Accept Edits' },
      { id: 'plan', name: 'Plan' },
      { id: 'dont-ask', name: "Don't Ask" },
      { id: 'bypass', name: 'Bypass Permissions' },
    ],
  },
  configOptions: [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'acme/model-one',
      options: [
        { value: 'acme/model-one', name: 'Model One' },
        { value: 'acme/model-two', name: 'Model Two' },
      ],
    },
    {
      id: 'effort',
      name: 'Effort',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
    },
  ],
  models: {
    currentModelId: 'acme/model-one',
    availableModels: [
      { modelId: 'acme/model-one', name: 'Model One', description: 'Synthetic default model' },
      { modelId: 'acme/model-two', name: 'Model Two' },
    ],
  },
};

test('session/new models parse into available + current with default marking', () => {
  const { available, current } = modelsFromHandshakeSpec(commandCodeAcpSpec.models?.session, sessionResult);
  assert.equal(current, 'acme/model-one');
  assert.deepEqual(
    available.map((model) => ({ id: model.id, name: model.name, default: model.default })),
    [
      { id: 'acme/model-one', name: 'Model One', default: true },
      { id: 'acme/model-two', name: 'Model Two', default: undefined },
    ],
  );
  assert.equal(commandCodeSessionModelId({ value: 'acme/fallback' }), 'acme/fallback');
});

test('model selection uses set_config_option so effort levels refresh with the model', () => {
  assert.equal(commandCodeAcpSpec.models?.set?.method, 'session/set_config_option');
  assert.deepEqual(commandCodeAcpSpec.models?.set?.params({ session: 'ses-cc-1', model: 'acme/model-two' }), {
    sessionId: 'ses-cc-1',
    configId: 'model',
    value: 'acme/model-two',
  });
});

test('thought_level effort maps to a thought config option separate from the model option', () => {
  const options = configOptionsFromAcp(sessionResult, { excludeModel: true, excludeMode: true });
  assert.deepEqual(
    options.map((option) => option.id),
    ['effort'],
  );
  const thought = thoughtConfigOption(options);
  assert.equal(thought?.category, 'thought');
  assert.equal(thought?.current, 'high');
  assert.deepEqual(
    thought?.choices?.map((choice) => choice.value),
    ['default', 'low', 'medium', 'high'],
  );
});

test('Command Code singular config_option_update maps through the adapter marker', () => {
  const update = {
    sessionUpdate: 'config_option_update',
    configOptions: [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'acme/model-two',
        options: [{ value: 'acme/model-two', name: 'Model Two' }],
      },
      {
        id: 'effort',
        name: 'Effort',
        category: 'thought_level',
        type: 'select',
        currentValue: 'medium',
        options: [
          { value: 'default', name: 'Default' },
          { value: 'medium', name: 'Medium' },
        ],
      },
    ],
  };
  const events = eventsFromUpdate(update, commandCodeConfigOptionMarker);
  assert.equal(events.length, 1);
  const event = events[0];
  assert.equal(event?.type, 'config');
  assert.deepEqual(event?.type === 'config' ? event.options.map((option) => option.id) : [], ['effort']);
  assert.equal(event?.type === 'config' ? thoughtConfigOption(event.options)?.current : undefined, 'medium');
  assert.deepEqual(
    eventsFromUpdate(
      { sessionUpdate: 'config_option_update', configOptions: [] },
      commandCodeConfigOptionMarker,
    ),
    [],
  );
  assert.equal(commandCodeConfigOptionMarker({ sessionUpdate: 'agent_message_chunk' }), null);
});

test('model list parser accepts the CLI table and ignores headers', () => {
  const parsed = parseCommandCodeModels(
    [
      'Available models  ·  115 models',
      '',
      'DeepSeek',
      '',
      'acme/first-model              synthetic description (default)',
      'acme/second-model            another synthetic model',
      '',
      'Sections without two  spaces are skipped',
      'Docs:  https://example.com/models',
      'trailing/headless-model      headless only note',
    ].join('\n'),
  );
  assert.deepEqual(parsed, [{ id: 'acme/first-model', default: true }, { id: 'acme/second-model' }]);
});

test('catalog cache supplies display names from the cache file, a bare catalog and aliases', () => {
  const fromCache = parseCommandCodeCatalogNames({
    fetchedAt: 10,
    body: {
      data: [
        {
          id: 'acme/Model-One',
          name: 'Model One (latest)',
          aliases: ['acme/model-one-alias'],
          display: { label: 'Model One (latest)', description: 'synthetic description' },
        },
        { id: 'acme/model-two', display: { label: 'Model Two' } },
        { id: 'acme/unnamed', display: {} },
        { display: { label: 'No Id' } },
      ],
    },
  });
  assert.equal(fromCache.get('acme/model-one'), 'Model One (latest)');
  assert.equal(fromCache.get('acme/model-one-alias'), 'Model One (latest)');
  assert.equal(fromCache.get('acme/model-two'), 'Model Two');
  assert.equal(fromCache.size, 3);

  const bare = parseCommandCodeCatalogNames({
    data: [{ id: 'acme/model-three', name: 'Model Three' }],
  });
  assert.deepEqual([...bare], [['acme/model-three', 'Model Three']]);
  assert.equal(parseCommandCodeCatalogNames(null).size, 0);
  assert.equal(parseCommandCodeCatalogNames({ body: { data: 'nope' } }).size, 0);
});

test('readCommandCodeCatalogNames prefers the newest cached catalog and degrades to empty', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dirijen-commandcode-catalog-'));
  try {
    const root = join(home, '.commandcode', 'cache', 'model-catalog', 'v1');
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, 'catalog-older.json'),
      JSON.stringify({
        fetchedAt: 1,
        body: { data: [{ id: 'acme/model-one', display: { label: 'Older Name' } }] },
      }),
      'utf8',
    );
    await writeFile(
      join(root, 'catalog-newer.json'),
      JSON.stringify({
        fetchedAt: 2,
        body: {
          data: [
            { id: 'acme/model-one', display: { label: 'Newer Name' } },
            { id: 'acme/model-two', display: { label: 'Second Name' } },
          ],
        },
      }),
      'utf8',
    );
    await writeFile(join(root, 'catalog-broken.json'), '{not json', 'utf8');

    const names = await readCommandCodeCatalogNames({ HOME: home });
    assert.equal(names.get('acme/model-one'), 'Newer Name');
    assert.equal(names.get('acme/model-two'), 'Second Name');
  } finally {
    await rm(home, { recursive: true, force: true });
  }

  const missing = await readCommandCodeCatalogNames({ HOME: join(home, 'absent-home') });
  assert.equal(missing.size, 0);
});

test('catalog names enrich listed models by case-insensitive id and leave unknown ids untouched', () => {
  const names = new Map([['acme/model-one', 'Model One (latest)']]);
  assert.deepEqual(
    applyCommandCodeCatalogNames([{ id: 'acme/model-one', default: true }, { id: 'acme/other' }], names),
    [{ id: 'acme/model-one', default: true, name: 'Model One (latest)' }, { id: 'acme/other' }],
  );
  assert.deepEqual(applyCommandCodeCatalogNames([], names), []);
  assert.deepEqual(applyCommandCodeCatalogNames([{ id: 'acme/other' }], new Map()), [{ id: 'acme/other' }]);
});
