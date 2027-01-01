import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RECIPE_MENTION_ID_PATTERN } from '@dirijen/web-sdk';
import type { CoordinationRecipeDto } from '@dirijen/web-sdk/client';
import { recipeEditorExtensionPoint } from '@dirijen/web-sdk/client';
import { TooltipProvider } from '@dirijen/web-sdk/ui';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from '../src/client/hooks/app-context.tsx';
import type { EventHub } from '../src/client/hooks/event-hub.ts';
import {
  CoordinationRecipesPane,
  emptyRecipeDraft,
  recipeBlockPreview,
  recipeDraftFromDto,
  validateRecipeDraft,
} from '../src/client/settings/coordination-recipes-pane.tsx';
import {
  cloneRecipeId,
  RECIPE_MAX_DESCRIPTION_LENGTH,
  RECIPE_MAX_NAME_LENGTH,
  RECIPE_MAX_SIDECAR_BYTES,
  RECIPE_MAX_SKILL_BYTES,
  RECIPE_MAX_VERSION_LENGTH,
} from '../src/client/settings/recipes/recipe-draft.ts';
import { SettingsHostProvider } from '../src/client/settings/settings-host.tsx';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'IS_REACT_ACT_ENVIRONMENT',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'PointerEvent',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

async function withDom(fn: (win: Window) => Promise<void>): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 900 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent ?? win.MouseEvent,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const desc = prev[key];
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  }
}

function mockEventHub(): EventHub {
  const status = { connected: true, error: null, lastSeq: 0 };
  return {
    subscribe: () => () => {},
    observeStatus: () => () => {},
    status: () => status,
    recent: () => [],
    close: () => {},
  };
}

const BASE_RECIPE: CoordinationRecipeDto = {
  id: 'council',
  name: 'Council',
  description: 'Deliberate with a peer panel',
  source: 'builtin',
  version: '1',
  phases: ['setup', 'spawning', 'rounds', 'synthesis', 'closed'],
  initialPhase: 'setup',
  skillName: 'dirijen-recipe-council',
  skillDigest: '1'.repeat(64),
  viewerKind: 'default',
  body: 'Coordinate via {{run_id}} with role {{role}}.',
  references: [],
  editable: false,
};

const USER_RECIPE: CoordinationRecipeDto = {
  ...BASE_RECIPE,
  id: 'security-audit',
  name: 'Security Audit',
  description: 'Audit repository changes',
  source: 'user',
  version: '2',
  phases: ['scoping', 'checks', 'closed'],
  initialPhase: 'scoping',
  skillName: 'dirijen-recipe-security-audit',
  skillDigest: '2'.repeat(64),
  body: 'Audit {{run_id}} in {{root_id}}.',
  references: [{ path: 'references/checklist.md', content: 'Checklist for {{root_id}}.' }],
  editable: true,
};

const BROKEN_RECIPE: CoordinationRecipeDto = {
  ...USER_RECIPE,
  id: 'broken-recipe',
  name: 'Broken Recipe',
  description: 'Contains an unknown placeholder',
  body: 'Oops {{missing}}.',
};

const WORKSPACE_RECIPE: CoordinationRecipeDto = {
  ...USER_RECIPE,
  id: 'repo-review',
  name: 'Repo Review',
  description: 'Workspace-controlled review recipe',
  source: 'workspace',
  skillName: 'dirijen-recipe-repo-review',
};

test('recipe draft validation mirrors server caps and unknown placeholder checks', () => {
  const empty = validateRecipeDraft(emptyRecipeDraft());
  assert.ok(empty.errors.some((error) => error.includes('Recipe id must match')));
  assert.ok(empty.errors.some((error) => error.includes('Name is required')));

  const validDraft = recipeDraftFromDto(USER_RECIPE);
  assert.deepEqual(validateRecipeDraft(validDraft).errors, []);

  const unknown = validateRecipeDraft({ ...validDraft, body: 'Check {{nope}} and {{role}}.' });
  assert.deepEqual(unknown.unknownPlaceholders, ['nope']);
  assert.ok(unknown.errors.some((error) => error.includes('Unknown template placeholder')));

  const noClosed = validateRecipeDraft({
    ...validDraft,
    phases: ['scoping', 'checks'],
    initialPhase: 'scoping',
  });
  assert.ok(noClosed.errors.some((error) => error.includes("must include 'closed'")));
  const reserved = validateRecipeDraft({ ...validDraft, id: 'council' });
  assert.ok(reserved.errors.some((error) => error.includes('reserved')));
  const frontier = validateRecipeDraft({
    ...validDraft,
    scope: 'workspace',
    defaultMaxCostTier: 'frontier',
  });
  assert.ok(frontier.errors.some((error) => error.includes("cannot default to the 'frontier'")));

  const preview = recipeBlockPreview(validDraft, null);
  assert.ok(preview !== undefined);
  assert.match(preview, /<dirijen_recipe_mention/);
  assert.match(preview, /id="security-audit"/);
  assert.match(preview, /phases="scoping,checks,closed"/);
});

test('recipe draft validation mirrors server name/description/version/viewer/path/byte caps', () => {
  const base = recipeDraftFromDto(USER_RECIPE);
  assert.deepEqual(validateRecipeDraft(base).errors, []);

  const tooLongName = validateRecipeDraft({
    ...base,
    name: 'n'.repeat(RECIPE_MAX_NAME_LENGTH + 1),
  });
  assert.ok(tooLongName.errors.some((error) => error.includes('Name must be at most 80')));
  assert.equal(
    validateRecipeDraft({ ...base, name: `  ${'n'.repeat(RECIPE_MAX_NAME_LENGTH)}  ` }).errors.length,
    0,
  );

  assert.ok(
    validateRecipeDraft({ ...base, description: 'd'.repeat(RECIPE_MAX_DESCRIPTION_LENGTH + 1) }).errors.some(
      (error) => error.includes('Description must be at most 280'),
    ),
  );
  assert.ok(
    validateRecipeDraft({ ...base, version: '1'.repeat(RECIPE_MAX_VERSION_LENGTH + 1) }).errors.some(
      (error) => error.includes('Version is required'),
    ),
  );
  assert.ok(
    validateRecipeDraft({ ...base, viewerKind: 'BadKind' }).errors.some((error) =>
      error.includes('Invalid viewer kind slug'),
    ),
  );
  for (const badPath of [
    'SKILL.md',
    '../outside.md',
    'other/file.md',
    'references/../a.md',
    'references/a.txt',
  ]) {
    assert.ok(
      validateRecipeDraft({
        ...base,
        references: [{ path: badPath, content: 'safe' }],
      }).errors.some((error) => error.includes('Invalid reference path')),
      `Expected invalid reference path error for ${badPath}`,
    );
  }
  assert.ok(
    validateRecipeDraft({ ...base, body: 'b'.repeat(RECIPE_MAX_SKILL_BYTES) }).errors.some((error) =>
      error.includes('SKILL.md exceeds'),
    ),
  );
  assert.ok(
    validateRecipeDraft({
      ...base,
      recipeData: { blob: 'q'.repeat(RECIPE_MAX_SIDECAR_BYTES) },
    }).errors.some((error) => error.includes('recipe.json exceeds')),
  );
});

test('clone recipe ids stay within the 48-char mention pattern', () => {
  assert.equal(cloneRecipeId('council'), 'council-copy');
  const maxLengthId = 'a'.repeat(48);
  for (const sourceId of [maxLengthId, 'long-recipe-'.repeat(4), '1234567890'.repeat(5), '###']) {
    const id = cloneRecipeId(sourceId);
    assert.equal(RECIPE_MENTION_ID_PATTERN.test(id), true, `Invalid clone id "${id}"`);
    assert.ok(id.length <= 48);
  }
});

test('CoordinationRecipesPane filters tiers, clones, edits, validates placeholders, deletes, and hosts custom editors', async () => {
  await withDom(async (win) => {
    const recipes = new Map<string, CoordinationRecipeDto>([
      ['council', BASE_RECIPE],
      ['security-audit', USER_RECIPE],
      ['broken-recipe', BROKEN_RECIPE],
      ['repo-review', WORKSPACE_RECIPE],
    ]);
    const upsertCalls: Array<Record<string, unknown>> = [];
    const removeCalls: Array<Record<string, unknown>> = [];
    const client = {
      session: async () => ({ id: 'ses_1', cwd: '/workspace/repo' }),
      coordinationRecipes: async () => ({ recipes: [...recipes.values()] }),
      coordinationRecipe: async (id: string) => ({ recipe: recipes.get(id) ?? null }),
      upsertCoordinationRecipe: async (id: string, body: Record<string, unknown>) => {
        upsertCalls.push({ id, ...body });
        const existing = recipes.get(id);
        const recipe: CoordinationRecipeDto = {
          ...BASE_RECIPE,
          ...(existing ?? {}),
          id,
          name: String(body['name'] ?? id),
          description: String(body['description'] ?? ''),
          source: body['scope'] === 'workspace' ? 'workspace' : 'user',
          version: String(body['version'] ?? '1'),
          phases: (body['phases'] as readonly string[]) ?? ['closed'],
          initialPhase: String(body['initialPhase'] ?? 'closed'),
          viewerKind: String(body['viewerKind'] ?? 'default'),
          body: String(body['body'] ?? ''),
          references: (body['references'] as CoordinationRecipeDto['references']) ?? [],
          editable: true,
        };
        recipes.set(id, recipe);
        return { recipe };
      },
      removeCoordinationRecipe: async (id: string, opts: Record<string, unknown>) => {
        removeCalls.push({ id, ...opts });
        return { removed: recipes.delete(id) };
      },
    };
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    const disposeEditor = recipeEditorExtensionPoint.contribute({
      id: 'test-security-editor',
      pluginId: 'test-plugin',
      layer: 'user',
      priority: 10,
      spec: {
        id: 'test-security-editor',
        priority: 10,
        supports: (recipe) => recipe?.id === 'security-audit',
        render: (ctx) =>
          React.createElement(
            'div',
            { 'data-ui': 'test-recipe-editor', 'data-body': ctx.draft.body },
            'Plugin recipe editor',
          ),
      },
    });
    try {
      await act(async () => {
        const Provider = AppProvider as unknown as React.ComponentType<{
          services: { client: never; events: EventHub };
          children?: React.ReactNode;
        }>;
        root.render(
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(
              Provider,
              { services: { client: client as never, events: mockEventHub() } },
              React.createElement(
                SettingsHostProvider,
                { value: { sessionId: 'ses_1', onClose: () => {}, openSettings: () => {} } },
                React.createElement(CoordinationRecipesPane),
              ),
            ),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 30));
      });

      assert.equal(host.querySelectorAll('[data-ui="recipe-row"]').length, 4);
      // Tier filter and search are tucked behind the Filter toggle.
      const filterToggle = host.querySelector('[data-ui="recipe-filters-toggle"]') as unknown as {
        click(): void;
      };
      assert.ok(filterToggle);
      await act(async () => {
        filterToggle.click();
      });
      const tierButtons = Array.from(host.querySelectorAll('button[role="radio"]')) as unknown as Array<{
        textContent: string | null;
        click(): void;
      }>;
      const workspaceFilter = tierButtons.find((button) => (button.textContent ?? '').trim() === 'Workspace');
      assert.ok(workspaceFilter);
      await act(async () => {
        workspaceFilter.click();
      });
      assert.equal(host.querySelectorAll('[data-ui="recipe-row"]').length, 1);
      const allFilter = tierButtons.find((button) => (button.textContent ?? '').trim() === 'All');
      assert.ok(allFilter);
      await act(async () => {
        allFilter.click();
      });

      // Edit user recipe: custom recipeEditor extension replaces markdown body editor.
      const securityRow = host.querySelector('[data-recipe-id="security-audit"]');
      assert.ok(securityRow);
      const editSecurity = securityRow.querySelector('[data-ui="recipe-edit"]') as unknown as {
        click(): void;
      };
      assert.ok(editSecurity);
      await act(async () => {
        editSecurity.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      assert.ok(host.querySelector('[data-ui="recipe-editor"]'));
      assert.equal(
        (host.querySelector('[data-ui="recipe-id-input"]') as unknown as HTMLInputElement).disabled,
        true,
      );
      const customEditor = host.querySelector('[data-ui="test-recipe-editor"]');
      assert.ok(customEditor);
      assert.equal(customEditor.getAttribute('data-body'), 'Audit {{run_id}} in {{root_id}}.');
      assert.match(host.textContent ?? '', /references\/checklist\.md/);

      // Clone builtin recipe: fetches full definition, prefills valid draft, shows block preview, saves.
      const councilRow = host.querySelector('[data-recipe-id="council"]');
      assert.ok(councilRow);
      const clone = councilRow.querySelector('[data-ui="recipe-clone"]') as unknown as { click(): void };
      assert.ok(clone);
      await act(async () => {
        clone.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      const idInput = host.querySelector('[data-ui="recipe-id-input"]') as unknown as HTMLInputElement;
      assert.equal(idInput.value, 'council-copy');
      assert.equal(idInput.disabled, false);
      const preview = host.querySelector('[data-ui="recipe-block-preview"]');
      assert.match(preview?.textContent ?? '', /<dirijen_recipe_mention/);
      assert.match(preview?.textContent ?? '', /id="council-copy"/);
      const save = host.querySelector('[data-ui="recipe-save"]') as unknown as {
        disabled: boolean;
        click(): void;
      };
      assert.equal(save.disabled, false);
      await act(async () => {
        save.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      assert.equal(upsertCalls.length, 1);
      assert.equal(upsertCalls[0]?.['id'], 'council-copy');
      assert.equal(upsertCalls[0]?.['scope'], 'user');
      assert.deepEqual(upsertCalls[0]?.['phases'], ['setup', 'spawning', 'rounds', 'synthesis', 'closed']);

      // Broken placeholder recipe shows live validation and disables Save (built-in markdown editor).
      const brokenRow = host.querySelector('[data-recipe-id="broken-recipe"]');
      assert.ok(brokenRow);
      const editBroken = brokenRow.querySelector('[data-ui="recipe-edit"]') as unknown as { click(): void };
      assert.ok(editBroken);
      await act(async () => {
        editBroken.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      assert.ok(host.querySelector('[data-ui="recipe-markdown-editor"]'));
      assert.match(host.textContent ?? '', /Unknown template placeholder "\{\{missing\}\}"/);
      const brokenSave = host.querySelector('[data-ui="recipe-save"]') as unknown as { disabled: boolean };
      assert.equal(brokenSave.disabled, true);

      // Delete workspace recipe sends workspace scope + cwd.
      const workspaceRow = host.querySelector('[data-recipe-id="repo-review"]');
      assert.ok(workspaceRow);
      const del = workspaceRow.querySelector('[data-ui="recipe-delete"]') as unknown as { click(): void };
      assert.ok(del);
      await act(async () => {
        del.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      assert.equal(removeCalls.length, 1);
      assert.equal(removeCalls[0]?.['id'], 'repo-review');
      assert.equal(removeCalls[0]?.['scope'], 'workspace');
      assert.equal(removeCalls[0]?.['cwd'], '/workspace/repo');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      assert.equal(host.querySelector('[data-recipe-id="repo-review"]'), null);
    } finally {
      disposeEditor();
      act(() => root.unmount());
    }
  });
});

test('CoordinationRecipesPane clones a max-length recipe id into a valid slug', async () => {
  await withDom(async (win) => {
    const longId = 'long-recipe-'.repeat(4);
    const longRecipe: CoordinationRecipeDto = {
      ...USER_RECIPE,
      id: longId,
      name: 'Long Recipe',
      skillName: `dirijen-recipe-${longId}`,
    };
    const client = {
      session: async () => ({ id: 'ses_1', cwd: '/workspace/repo' }),
      coordinationRecipes: async () => ({ recipes: [longRecipe] }),
      coordinationRecipe: async () => ({ recipe: longRecipe }),
    };
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        const Provider = AppProvider as unknown as React.ComponentType<{
          services: { client: never; events: EventHub };
          children?: React.ReactNode;
        }>;
        root.render(
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(
              Provider,
              { services: { client: client as never, events: mockEventHub() } },
              React.createElement(
                SettingsHostProvider,
                { value: { sessionId: 'ses_1', onClose: () => {}, openSettings: () => {} } },
                React.createElement(CoordinationRecipesPane),
              ),
            ),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      const clone = host.querySelector('[data-ui="recipe-clone"]') as unknown as { click(): void };
      assert.ok(clone);
      await act(async () => {
        clone.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      const idInput = host.querySelector('[data-ui="recipe-id-input"]') as unknown as HTMLInputElement;
      assert.equal(RECIPE_MENTION_ID_PATTERN.test(idInput.value), true);
      assert.ok(idInput.value.length <= 48);
      const save = host.querySelector('[data-ui="recipe-save"]') as unknown as { disabled: boolean };
      assert.equal(save.disabled, false);
    } finally {
      act(() => root.unmount());
    }
  });
});
