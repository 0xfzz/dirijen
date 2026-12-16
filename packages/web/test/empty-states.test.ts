/**
 * Native empty-state contracts (empty-states redesign):
 * - starter ranking floats the dirty-diff review first with its live count
 * - sidebar blueprint zero-state resolves the canonical split schematics
 * - no host surface renders the retired card slab anymore
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { paneBlueprintLabel, sidebarPaneBlueprints } from '../src/client/thread/pane-template-registry.ts';
import { rankThreadStarters, STARTER_PROMPTS } from '../src/client/thread/thread-starters.ts';

function readSource(relPath: string): string {
  return readFileSync(new URL(`../src/client/${relPath}`, import.meta.url), 'utf8');
}

test('rankThreadStarters keeps declaration order on a clean tree', () => {
  const ranked = rankThreadStarters({ dirtyCount: 0 });
  assert.deepEqual(
    ranked.map((starter) => starter.id),
    STARTER_PROMPTS.map((starter) => starter.id),
  );
  assert.equal(ranked[1]?.title, 'Review local changes');
});

test('rankThreadStarters floats the dirty-diff review first with its live count', () => {
  const ranked = rankThreadStarters({ dirtyCount: 3 });
  assert.equal(ranked[0]?.id, 'diff');
  assert.equal(ranked[0]?.title, 'Review 3 uncommitted changes');
  assert.equal(ranked[1]?.id, 'explore');

  const single = rankThreadStarters({ dirtyCount: 1 });
  assert.equal(single[0]?.title, 'Review 1 uncommitted change');

  assert.equal(rankThreadStarters({ dirtyCount: 5 }, 2).length, 2);
  assert.equal(rankThreadStarters({ dirtyCount: 5 }, 2)[0]?.id, 'diff');
});

test('sidebarPaneBlueprints resolves side-by-side, main+stack, and grid schematics', () => {
  const blueprints = sidebarPaneBlueprints(3);
  assert.deepEqual(
    blueprints.map((spec) => spec.id),
    ['cols-2', 'left-1-right-2', 'grid-2x2'],
  );
  assert.deepEqual(
    blueprints.map((spec) => paneBlueprintLabel(spec)),
    ['Side by side', 'Main + 2 stack', '2×2 grid'],
  );
  for (const spec of blueprints) assert.ok(spec.slotCount >= 2);
});

test('no host empty surface uses the retired card slab', () => {
  const migratedFiles = [
    'thread/transcript-view.tsx',
    'thread/session-pane.tsx',
    'sidebar/sessions-sidebar.tsx',
    'files/files-panel.tsx',
    'git/git-panel.tsx',
    'git/git-file-list.tsx',
    'files/file-browser.tsx',
    'panels/overview-panel.tsx',
    'panels/registry.tsx',
    'panels/logs-panel.tsx',
    'panels/inspector-empty-state.tsx',
    'thread/new-session/native-resume-tab.tsx',
    'thread/new-session/onboarding-subpanel.tsx',
    'plugins/manager-page.tsx',
    'harnesses/harnesses-manager-page.tsx',
    'files/previewers/unsupported-preview.tsx',
    'files/previewers/image-preview.tsx',
    'files/previewers/universal-preview.tsx',
    'gallery/gallery-workspace.tsx',
    'gallery/gallery-components.tsx',
  ];
  for (const relPath of migratedFiles) {
    const source = readSource(relPath);
    assert.ok(!/surface=\{?["']card["']\}?/.test(source), `${relPath} still renders a card slab`);
  }
});

test('retired zero-state narration is gone from the shell surfaces', () => {
  assert.ok(!readSource('thread/transcript-view.tsx').includes('No messages yet'));
  assert.ok(!readSource('sidebar/sessions-sidebar.tsx').includes('No panes yet'));
  assert.ok(!readSource('panels/logs-panel.tsx').includes('Waiting for logs'));
  assert.ok(!readSource('files/file-browser.tsx').includes('Empty directory'));
});

test('starters have one shared source and the gallery documents every variant', () => {
  assert.ok(
    readSource('thread/new-session/onboarding-subpanel.tsx').includes("from '../thread-starters.ts'"),
  );
  assert.ok(readSource('thread/thread-empty-canvas.tsx').includes('rankThreadStarters'));

  const gallery = readSource('gallery/gallery-components.tsx');
  for (const variant of ['variant="list"', 'variant="watermark"', 'variant="sheet"']) {
    assert.ok(gallery.includes(variant), `gallery is missing ${variant}`);
  }
  assert.ok(gallery.includes('<Kbd>'));
});
