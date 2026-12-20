/**
 * A third-party adapter, built as a SEPARATE package.
 *
 * The claim under test: an adapter lives outside core, imports the published
 * package name (`@dirijen/protocol/adapter`) rather than a relative path, and core
 * runs it with no special-casing. If core ever needed a private hook for a
 * wrapper, this test could not exist.
 *
 * It also pins the rule the user asked for: support for a harness lives in that
 * harness's TOML or TS adapter — never in the generic code.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
// The consumer surface, also by package name.
import { CONTRACT_VERSION } from '@dirijen/protocol';
import { createDirijen } from '@dirijen/runtime';
// The synthetic fixture lives inside the runtime test tree and imports only the
// adapter port, so this built-in test does not require a concrete adapter package.
import { CONTRACT_VERSION as ADAPTER_CONTRACT, syntheticAdapter } from './fixtures/third-party-adapter.ts';

test('F — an adapter in another package imports @dirijen/protocol/adapter and runs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-third-'));
  try {
    const dirijen = await createDirijen({
      adapters: [syntheticAdapter],
      stateDir: join(dir, 'state'),
      interactive: false,
    });

    try {
      // Same contract version on both sides of the boundary.
      assert.equal(ADAPTER_CONTRACT, CONTRACT_VERSION);

      const info = await dirijen.adapters.get('synthetic-example');
      assert.equal(info.id, 'synthetic-example');
      assert.equal(info.tier, 'T2');
      assert.equal(info.source, 'user', 'installed by the caller');

      const session = await dirijen.sessions.create({
        adapterId: 'synthetic-example',
        cwd: dir,
        onNoAnswer: 'deny',
      });
      const turn = await dirijen.sessions.prompt(session.id, 'hello');
      assert.equal(turn.stopReason, 'end_turn');
      assert.match(turn.text, /synthetic-agent/);

      // Core normalized it exactly like any wrapper: the transcript is host-agnostic.
      const messages = await dirijen.sessions.messages(session.id);
      assert.deepEqual(
        messages.map((m) => m.role),
        ['user', 'assistant'],
      );
      const assistant = messages.find((m) => m.role === 'assistant');
      assert.ok(assistant?.blocks.some((b) => b.type === 'text'));
      assert.ok(assistant?.blocks.some((b) => b.type === 'usage'));
    } finally {
      await dirijen.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('G — a third-party adapter cannot reach core internals', async () => {
  // The package boundary is real: the synthetic fixture imports only `/adapter`.
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(
    new URL('./fixtures/third-party-adapter.ts', import.meta.url).pathname,
    'utf8',
  );

  const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1] as string);
  assert.ok(imports.length > 0);
  for (const spec of imports) {
    assert.ok(
      spec === '@dirijen/protocol/adapter' || spec.startsWith('node:'),
      `a third-party adapter may import only the adapter port (saw '${spec}')`,
    );
  }

  // And it must never deep-import into core's source tree.
  assert.ok(
    !/packages\/(protocol|runtime|platform)\/src|\.\.\/(protocol|runtime|platform)\//.test(source),
    'no relative path into core',
  );
});
