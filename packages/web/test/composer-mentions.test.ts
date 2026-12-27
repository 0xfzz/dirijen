import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildPluginMentionReference,
  type CoordinationRecipeDto,
  type PluginAgentToolPluginDto,
  type PromptReference,
} from '@dirijen/web-sdk';
import { promptReferenceExtensionPoint } from '@dirijen/web-sdk/client';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  findFileMentionMatch,
  findInlineMentionTokens,
  findMentionPaletteMatch,
  isInlineMentionQuery,
  pluginMentionToken,
  recipeMentionToken,
} from '../src/client/composer/mention/grammar.ts';
import {
  buildPluginPickerReference,
  buildRecipePickerReference,
  withInlineMentionReferences,
} from '../src/client/composer/mention-sources.ts';
import {
  filterPluginMentionEntries,
  PluginMentionDialog,
} from '../src/client/composer/mentions/plugin-mention-dialog.tsx';
import {
  filterRecipeMentionEntries,
  RecipeMentionDialog,
} from '../src/client/composer/mentions/recipe-mention-dialog.tsx';
import {
  PluginMentionConfigFields,
  RecipeMentionConfigFields,
} from '../src/client/composer/reference-presentations.tsx';
import { preflightPluginMentions, preflightRecipeMentions } from '../src/client/lib/preflight.ts';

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
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  const proto = win.HTMLElement.prototype as unknown as {
    open?: boolean;
    showModal?: () => void;
    close?: () => void;
  };
  if (typeof proto.showModal !== 'function') {
    proto.showModal = function showModal(this: HTMLElement) {
      this.setAttribute('open', '');
      (this as unknown as { open: boolean }).open = true;
    };
  }
  if (typeof proto.close !== 'function') {
    proto.close = function close(this: HTMLElement) {
      this.removeAttribute('open');
      (this as unknown as { open: boolean }).open = false;
    };
  }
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

const CAMERA_PLUGIN: PluginAgentToolPluginDto = {
  id: 'example-home-camera',
  displayName: 'Example Home Camera',
  description: 'Inspect and control synthetic cameras',
  summary: 'Home camera tools',
  toolNames: ['pause', 'resume', 'status'],
  tools: [
    { name: 'pause', description: 'Pause camera recording', readOnly: false },
    { name: 'resume', description: 'Resume camera recording', readOnly: false },
    { name: 'status', description: 'Read camera status', readOnly: true },
  ],
  readOnly: false,
  destructive: false,
  hasGuide: true,
};

const SECURITY_AUDIT: CoordinationRecipeDto = {
  id: 'security-audit',
  name: 'Security Audit',
  description: 'Audit repository changes for security regressions',
  source: 'workspace',
  version: '2',
  phases: ['scoping', 'checks', 'closed'],
  initialPhase: 'scoping',
  skillName: 'dirijen-recipe-security-audit',
  skillDigest: 'a'.repeat(64),
  viewerKind: 'default',
  body: 'Audit {{run_id}}.',
  references: [],
  editable: true,
};

const COUNCIL_RECIPE: CoordinationRecipeDto = {
  ...SECURITY_AUDIT,
  id: 'council',
  name: 'Council',
  description: 'Deliberate with a peer panel',
  source: 'builtin',
  version: '1',
  phases: ['setup', 'spawning', 'rounds', 'synthesis', 'closed'],
  initialPhase: 'setup',
  skillName: 'dirijen-recipe-council',
  editable: false,
};

test('inline @plugin:/@recipe: grammar recognizes typed tokens without hijacking the files palette', () => {
  const text = 'Inspect @plugin:example-home-camera and run @recipe:security-audit next.';
  const tokens = findInlineMentionTokens(text);
  assert.deepEqual(
    tokens.map((token) => [token.prefix, token.id, token.raw]),
    [
      ['plugin', 'example-home-camera', '@plugin:example-home-camera'],
      ['recipe', 'security-audit', '@recipe:security-audit'],
    ],
  );
  assert.equal(pluginMentionToken('example-home-camera'), '@plugin:example-home-camera');
  assert.equal(recipeMentionToken('security-audit'), '@recipe:security-audit');
  assert.equal(isInlineMentionQuery('plugin:example-home-camera'), true);
  assert.equal(isInlineMentionQuery('recipe:council'), true);
  assert.equal(findMentionPaletteMatch('@plugin:example-home-camera', 28), null);
  assert.equal(findMentionPaletteMatch('@recipe:council', 14), null);
  assert.ok(findMentionPaletteMatch('@composer', 9) !== null);
  assert.deepEqual(findInlineMentionTokens('email@plugin:not-a-mention'), []);
  assert.equal(findFileMentionMatch('Run @plugin:example-home-camera', 31), null);
  assert.equal(findFileMentionMatch('Run @recipe:security-audit', 26), null);
  assert.equal(findFileMentionMatch('Run @PLUGIN:example-home-camera', 31), null);
  assert.equal(findFileMentionMatch('Run @ses_42', 11), null);
  assert.deepEqual(findFileMentionMatch('Inspect @src/app.ts', 19), {
    start: 8,
    end: 19,
    query: 'src/app.ts',
  });
});

test('inline @plugin:<id> read-only preflight warns about all mutating plugin tools', () => {
  const inlineRefs = withInlineMentionReferences('@plugin:example-home-camera', []);
  assert.equal(inlineRefs.length, 1);
  const inline = inlineRefs[0];
  assert.ok(inline !== undefined);
  assert.deepEqual(inline.data?.['tools'], []);
  const inlineReadOnly: PromptReference = {
    ...inline,
    data: { ...inline.data, mode: 'read-only' },
  };
  const allToolsIssues = preflightPluginMentions([inlineReadOnly], { plugins: [CAMERA_PLUGIN] });
  assert.equal(
    allToolsIssues.some(
      (issue) =>
        issue.code === 'PLUGIN_READ_ONLY_MODE' &&
        issue.severity === 'warning' &&
        issue.message.includes('pause') &&
        issue.message.includes('resume'),
    ),
    true,
  );

  const emptyMetadataPlugin: PluginAgentToolPluginDto = {
    ...CAMERA_PLUGIN,
    toolNames: [],
    tools: [],
  };
  const fromExplicitMetadata = preflightPluginMentions([inlineReadOnly], {
    plugins: [emptyMetadataPlugin],
    pluginAgentTools: CAMERA_PLUGIN.tools,
  });
  assert.equal(
    fromExplicitMetadata.some(
      (issue) => issue.code === 'PLUGIN_READ_ONLY_MODE' && issue.message.includes('pause'),
    ),
    true,
  );

  const conservative = preflightPluginMentions([inlineReadOnly], { plugins: [emptyMetadataPlugin] });
  assert.equal(
    conservative.some((issue) => issue.code === 'PLUGIN_READ_ONLY_MODE'),
    true,
  );

  const readOnlyOnlyPlugin: PluginAgentToolPluginDto = {
    ...CAMERA_PLUGIN,
    tools: CAMERA_PLUGIN.tools.map((tool) => ({ ...tool, readOnly: true })),
  };
  const safeIssues = preflightPluginMentions([inlineReadOnly], { plugins: [readOnlyOnlyPlugin] });
  assert.equal(
    safeIssues.some((issue) => issue.code === 'PLUGIN_READ_ONLY_MODE'),
    false,
  );
});

test('inline mention references promote typed tokens into deduped composer references', () => {
  const existing = buildPluginPickerReference(CAMERA_PLUGIN, {
    scope: 'session',
    mode: 'read-write',
    tools: ['status'],
  });
  assert.ok(existing !== null);
  const refs = withInlineMentionReferences(
    'Check @plugin:example-home-camera and @recipe:security-audit, then @plugin:example-home-camera',
    [existing as PromptReference],
  );
  assert.equal(refs.length, 2);
  const recipe = refs.find((ref) => ref.kind === 'recipe');
  assert.ok(recipe !== undefined);
  assert.equal(recipe.token, '@recipe:security-audit');
  assert.equal(recipe.data?.['recipeId'], 'security-audit');
  const plugin = refs.find((ref) => ref.kind === 'plugin');
  assert.equal(plugin?.data?.['scope'], 'session');
});

test('recipe and plugin preflight checks warn on workspace/read-only and block missing/conflicting mentions', () => {
  const missingRecipe = buildRecipePickerReference({ ...SECURITY_AUDIT, id: 'missing-recipe' });
  assert.ok(missingRecipe !== null);
  const workspaceRef = buildRecipePickerReference(SECURITY_AUDIT);
  assert.ok(workspaceRef !== null);
  const missingWithRecipes = preflightRecipeMentions([missingRecipe as PromptReference], {
    recipes: [SECURITY_AUDIT],
  });
  assert.equal(
    missingWithRecipes.some((issue) => issue.code === 'RECIPE_NOT_FOUND' && issue.severity === 'blocking'),
    true,
  );

  const workspaceIssues = preflightRecipeMentions([workspaceRef as PromptReference], {
    recipes: [SECURITY_AUDIT],
  });
  assert.equal(
    workspaceIssues.some((issue) => issue.code === 'RECIPE_WORKSPACE_SOURCE' && issue.severity === 'warning'),
    true,
  );

  const multiple = preflightRecipeMentions(
    [workspaceRef as PromptReference, { ...workspaceRef, id: 'second' } as PromptReference],
    { recipes: [SECURITY_AUDIT] },
  );
  assert.equal(
    multiple.some((issue) => issue.code === 'RECIPE_MULTIPLE' && issue.severity === 'blocking'),
    true,
  );

  const liveWorker = {
    id: 'p_child',
    address: 'agent:p_child',
    rootId: 'p_root',
    parentId: 'p_root',
    depth: 1,
    role: 'worker',
    sessionId: null,
    adapterId: null,
    model: null,
    state: 'running',
    turnCount: 0,
    createdAt: 1,
    updatedAt: 1,
  };
  const conflict = preflightRecipeMentions([workspaceRef as PromptReference], {
    recipes: [COUNCIL_RECIPE, SECURITY_AUDIT],
    run: {
      id: 'p_root',
      originSessionId: 'ses_origin',
      cwd: '/workspace',
      kind: 'council',
      title: 'Council',
      state: 'active',
      deadlineAt: null,
      createdAt: 1,
      updatedAt: 1,
      meta: { recipe: 'council' },
    },
    participants: [liveWorker as never],
    messages: [],
  });
  assert.equal(
    conflict.some((issue) => issue.code === 'RECIPE_RUN_CONFLICT' && issue.severity === 'blocking'),
    true,
  );

  const staleIdle = preflightRecipeMentions([workspaceRef as PromptReference], {
    recipes: [COUNCIL_RECIPE, SECURITY_AUDIT],
    run: {
      id: 'p_root',
      originSessionId: 'ses_origin',
      cwd: '/workspace',
      kind: 'council',
      title: 'Council',
      state: 'active',
      deadlineAt: null,
      createdAt: 1,
      updatedAt: 1,
      meta: { recipe: 'council' },
    },
    participants: [],
    messages: [],
  });
  assert.equal(
    staleIdle.some((issue) => issue.code === 'RECIPE_RUN_CONFLICT'),
    false,
  );

  const readOnlyRef = buildPluginPickerReference(CAMERA_PLUGIN, {
    scope: 'turn',
    mode: 'read-only',
    tools: ['pause', 'status'],
  });
  assert.ok(readOnlyRef !== null);
  const pluginIssues = preflightPluginMentions([readOnlyRef as PromptReference], {
    plugins: [CAMERA_PLUGIN],
  });
  assert.equal(
    pluginIssues.some((issue) => issue.code === 'PLUGIN_READ_ONLY_MODE' && issue.severity === 'warning'),
    true,
  );
  const missingPlugin = preflightPluginMentions(
    [{ ...(readOnlyRef as PromptReference), data: { pluginId: 'missing-plugin' } }],
    { plugins: [CAMERA_PLUGIN] },
  );
  assert.equal(
    missingPlugin.some((issue) => issue.code === 'PLUGIN_NOT_FOUND' && issue.severity === 'blocking'),
    true,
  );
});

test('plugin and recipe mention chips render popovers with pin/read-only toggles and recipe phases', () => {
  const pluginRef = buildPluginMentionReference({
    id: 'example-home-camera',
    name: 'Example Home Camera',
    tools: ['pause', 'status'],
    scope: 'session',
    mode: 'read-only',
  });
  assert.ok(pluginRef !== null);
  const pluginHtml = renderToStaticMarkup(
    React.createElement(PluginMentionConfigFields, {
      reference: pluginRef as PromptReference,
      onChange: () => {},
    }),
  );
  assert.match(pluginHtml, /data-ui="plugin-mention-config-popover"/);
  assert.match(pluginHtml, /Pin session/);
  assert.match(pluginHtml, /Read-only/);
  assert.match(pluginHtml, /Read-only mode rejects mutating plugin tools/);
  assert.match(pluginHtml, /pause/);
  assert.match(pluginHtml, /status/);

  const recipeRef = buildRecipePickerReference(SECURITY_AUDIT);
  assert.ok(recipeRef !== null);
  assert.equal(
    promptReferenceExtensionPoint.resolved().find((c) => c.spec.kind === 'plugin')?.spec.label,
    'Plugin',
  );
  assert.equal(
    promptReferenceExtensionPoint.resolved().find((c) => c.spec.kind === 'recipe')?.spec.label,
    'Recipe',
  );
  const recipeHtml = renderToStaticMarkup(
    React.createElement(RecipeMentionConfigFields, { reference: recipeRef as PromptReference }),
  );
  assert.match(recipeHtml, /data-ui="recipe-mention-config-popover"/);
  assert.match(recipeHtml, /scoping → checks → closed/);
  assert.match(recipeHtml, /Workspace recipe: repository-controlled/);
  assert.match(recipeHtml, /skill digest aaaaaaaaaaaa/);

  const inlineRecipeRefs = withInlineMentionReferences('@recipe:security-audit', []);
  const inlineRecipeRef = inlineRecipeRefs.find((ref) => ref.kind === 'recipe');
  assert.ok(inlineRecipeRef !== undefined);
  const inlineHtml = renderToStaticMarkup(
    React.createElement(RecipeMentionConfigFields, { reference: inlineRecipeRef }),
  );
  assert.match(inlineHtml, /Phases and digest unavailable for this inline recipe reference/);
  assert.doesNotMatch(inlineHtml, /pending/);
  assert.doesNotMatch(inlineHtml, /Phases:<\/span>\s*<span[^>]*>closed/);

  const resolvedHtml = renderToStaticMarkup(
    React.createElement(RecipeMentionConfigFields, {
      reference: inlineRecipeRef,
      recipes: [SECURITY_AUDIT],
    }),
  );
  assert.match(resolvedHtml, /scoping → checks → closed/);
  assert.match(resolvedHtml, /skill digest aaaaaaaaaaaa/);
  assert.doesNotMatch(resolvedHtml, /pending/);
});

test('PluginMentionDialog filters plugins and emits configured tool/scope/mode references', async () => {
  assert.deepEqual(
    filterPluginMentionEntries([CAMERA_PLUGIN], 'status').map((plugin) => plugin.id),
    ['example-home-camera'],
  );
  assert.deepEqual(filterPluginMentionEntries([CAMERA_PLUGIN], 'missing'), []);
  await withDom(async (win) => {
    const emitted: PromptReference[] = [];
    const changes: boolean[] = [];
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          React.createElement(PluginMentionDialog, {
            open: true,
            onOpenChange: (open) => changes.push(open),
            client: { agentToolsPlugins: async () => ({ plugins: [CAMERA_PLUGIN] }) },
            onAddReference: (reference) => emitted.push(reference),
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 15));
      });
      const option = win.document.querySelector('[data-ui="plugin-mention-option"]');
      assert.ok(option);
      assert.match(option.textContent ?? '', /Example Home Camera/);
      assert.match(option.textContent ?? '', /3 tools/);

      const scopeGroup = win.document.querySelector('[data-ui="plugin-mention-scope"]');
      const pinSession = Array.from(scopeGroup?.querySelectorAll('button[role="radio"]') ?? []).find(
        (button) => (button.textContent ?? '').trim() === 'Pin session',
      ) as unknown as { click(): void } | undefined;
      assert.ok(pinSession);
      await act(async () => {
        pinSession.click();
      });

      const modeGroup = win.document.querySelector('[data-ui="plugin-mention-mode"]');
      const readOnly = Array.from(modeGroup?.querySelectorAll('button[role="radio"]') ?? []).find(
        (button) => (button.textContent ?? '').trim() === 'Read-only',
      ) as unknown as { click(): void } | undefined;
      assert.ok(readOnly);
      await act(async () => {
        readOnly.click();
      });

      const addButton = win.document.querySelector('[data-ui="plugin-mention-add"]') as unknown as {
        click(): void;
        disabled: boolean;
      } | null;
      assert.ok(addButton);
      assert.equal(addButton.disabled, false);
      await act(async () => {
        addButton.click();
      });
      assert.equal(emitted.length, 1);
      assert.equal(emitted[0]?.kind, 'plugin');
      assert.equal(emitted[0]?.token, '@plugin:example-home-camera');
      assert.deepEqual(emitted[0]?.data, {
        pluginId: 'example-home-camera',
        scope: 'session',
        mode: 'read-only',
        tools: ['pause', 'resume', 'status'],
      });
      assert.equal(changes.includes(false), true);
    } finally {
      act(() => root.unmount());
    }
  });
});

test('RecipeMentionDialog filters tiers and emits a recipe reference with pinned phases block', async () => {
  assert.deepEqual(
    filterRecipeMentionEntries([SECURITY_AUDIT, COUNCIL_RECIPE], 'workspace').map((recipe) => recipe.id),
    ['security-audit'],
  );
  assert.deepEqual(
    filterRecipeMentionEntries([SECURITY_AUDIT, COUNCIL_RECIPE], 'deliberate').map((recipe) => recipe.id),
    ['council'],
  );
  await withDom(async (win) => {
    const emitted: PromptReference[] = [];
    const forked: boolean[] = [];
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          React.createElement(RecipeMentionDialog, {
            open: true,
            onOpenChange: (open) => forked.push(open),
            client: { coordinationRecipes: async () => ({ recipes: [SECURITY_AUDIT, COUNCIL_RECIPE] }) },
            cwd: '/workspace/repo',
            onAddReference: (reference) => emitted.push(reference),
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 15));
      });
      const options = Array.from(
        win.document.querySelectorAll('[data-ui="recipe-mention-option"]'),
      ) as unknown as Array<{
        textContent: string | null;
        click(): void;
      }>;
      assert.equal(options.length, 2);
      assert.ok(options.some((option) => option.textContent?.includes('Workspace recipe')));
      const workspaceOption = options.find((option) => option.textContent?.includes('Security Audit'));
      assert.ok(workspaceOption);
      await act(async () => {
        workspaceOption.click();
      });
      assert.equal(emitted.length, 1);
      assert.equal(emitted[0]?.kind, 'recipe');
      assert.equal(emitted[0]?.token, '@recipe:security-audit');
      assert.equal(emitted[0]?.data?.['recipeId'], 'security-audit');
      assert.equal(emitted[0]?.data?.['source'], 'workspace');
      assert.match(emitted[0]?.serialized ?? '', /<dirijen_recipe_mention/);
      assert.match(emitted[0]?.serialized ?? '', /phases="scoping,checks,closed"/);
      assert.equal(forked.includes(false), true);
    } finally {
      act(() => root.unmount());
    }
  });
});
