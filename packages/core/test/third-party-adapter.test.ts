/**
 * A third-party adapter, built as a SEPARATE package.
 *
 * The claim under test: an adapter lives outside core, imports the published
 * package name (`@dirijen/core/adapter`) rather than a relative path, and core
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

// Imported by PACKAGE NAME — the adapter's only view of core.
import { CONTRACT_VERSION as ADAPTER_CONTRACT, exampleAdapter } from '@dirijen/adapter-example';
// The consumer surface, also by package name.
import { CONTRACT_VERSION, createDirijen } from '@dirijen/core';

test('F — an adapter in another package imports @dirijen/core/adapter and runs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-third-'));
  try {
    const dirijen = await createDirijen({
      adapters: [exampleAdapter],
      stateDir: join(dir, 'state'),
      interactive: false,
    });

    try {
      // Same contract version on both sides of the boundary.
      assert.equal(ADAPTER_CONTRACT, CONTRACT_VERSION);

      const info = await dirijen.adapters.get('example');
      assert.equal(info.id, 'example');
      assert.equal(info.tier, 'T2');
      assert.equal(info.source, 'user', 'installed by the caller');

      const session = await dirijen.sessions.create({
        adapterId: 'example',
        cwd: dir,
        onNoAnswer: 'deny',
      });
      const turn = await dirijen.sessions.prompt(session.id, 'hello');
      assert.equal(turn.stopReason, 'end_turn');
      assert.match(turn.text, /example-agent/);

      // Core normalized it exactly like any wrapper: the transcript is host-agnostic.
      const messages = await dirijen.sessions.messages(session.id);
      assert.deepEqual(
        messages.map((m) => m.role),
        ['user', 'assistant'],
      );
      const assistant = messages.find((m) => m.role === 'assistant');
      assert.ok(assistant?.blocks.some((b) => b.type === 'text'));
      assert.ok(assistant?.blocks.some((b) => b.type === 'usage'));

      // The adapter's OWN resume convention survives; core did not inject one.
      const finished = await dirijen.sessions.get(session.id);
      assert.deepEqual(finished.resumeArgv, ['example-agent', '--continue', 'example-session']);
    } finally {
      await dirijen.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('G — a third-party adapter cannot reach core internals', async () => {
  // The package boundary is real: the example package declares only
  // `@dirijen/core` as a dependency and imports only `/adapter`.
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(
    new URL('../../adapter-example/src/index.ts', import.meta.url).pathname,
    'utf8',
  );

  const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1] as string);
  assert.ok(imports.length > 0);
  for (const spec of imports) {
    assert.ok(
      spec === '@dirijen/core/adapter' || spec.startsWith('node:'),
      `a third-party adapter may import only the adapter port (saw '${spec}')`,
    );
  }

  // And it must never deep-import into core's source tree.
  assert.ok(!/packages\/core\/src|\.\.\/core\//.test(source), 'no relative path into core');
});
