import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createAdapter, createExampleAdapter, EXAMPLE_DESCRIPTOR, exampleAdapter } from '../src/index.ts';

test('example descriptor matches the manifest identity and launch vocabulary', async () => {
  const manifest = JSON.parse(
    await readFile(new URL('../dirijen.adapter.json', import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as Record<
    string,
    unknown
  >;
  assert.equal(manifest['id'], EXAMPLE_DESCRIPTOR.id);
  assert.equal(manifest['displayName'], EXAMPLE_DESCRIPTOR.displayName);
  assert.equal(manifest['description'], EXAMPLE_DESCRIPTOR.description);
  assert.equal(manifest['homepage'], EXAMPLE_DESCRIPTOR.homepage);
  assert.equal(manifest['contractVersion'], EXAMPLE_DESCRIPTOR.contractVersion);
  assert.equal(manifest['entry'], EXAMPLE_DESCRIPTOR.entry);
  assert.equal(pkg['name'], '@dirijen/adapter-example');
  const settings = manifest['settingsSchema'] as { properties?: Record<string, unknown> };
  for (const key of ['binary', 'extraArgs', 'env']) {
    assert.ok(settings.properties?.[key] !== undefined, `manifest settingsSchema exposes ${key}`);
  }
  assert.equal(exampleAdapter.id, EXAMPLE_DESCRIPTOR.id);
  assert.equal(exampleAdapter.name, EXAMPLE_DESCRIPTOR.adapterName);
  assert.equal(createExampleAdapter().name, EXAMPLE_DESCRIPTOR.adapterName);
  assert.equal(createAdapter().id, EXAMPLE_DESCRIPTOR.id);
  const probe = await createExampleAdapter().probe();
  assert.equal(probe.installed, true);
  assert.equal(probe.installed ? probe.version : undefined, EXAMPLE_DESCRIPTOR.version);
});
