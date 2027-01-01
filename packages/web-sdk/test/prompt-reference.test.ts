import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COORDINATION_MENTIONS_NOTE } from '../src/contracts/coordination-mentions.ts';
import { PLUGIN_INDEX_NOTE } from '../src/contracts/plugin-index-block.ts';
import {
  buildPluginMentionReference,
  PLUGIN_MENTIONS_NOTE,
  parsePluginMentionsBlock,
  renderPluginMentionsBlock,
} from '../src/contracts/plugin-mentions.ts';
import { createDirijenBlockPrompt } from '../src/contracts/prompt-block.ts';
import {
  BUILTIN_PROMPT_REFERENCE_KINDS,
  buildPromptReference,
  composePromptWithReferences,
  isCoordinationTargetReference,
  relativeReferencePath,
} from '../src/contracts/prompt-reference.ts';
import {
  formatPromptReferencesContext,
  getPromptReferenceKind,
  listPromptReferenceKinds,
  parsePromptReferenceWire,
  recoverPromptReferencesFromText,
  registerPromptReferenceKind,
} from '../src/contracts/prompt-reference-kinds.ts';
import {
  insertReferenceToken,
  moveReferenceToken,
  orderPromptReferences,
  removeReferenceToken,
  segmentPromptText,
  uniqueReference,
} from '../src/contracts/prompt-reference-text.ts';
import {
  buildRecipeMentionReference,
  parseRecipeMentionBlock,
  RECIPE_MENTION_NOTE,
  renderRecipeMentionBlock,
} from '../src/contracts/recipe-mentions.ts';

test('plugin-defined references retain serialized context and generic data', () => {
  const serialized =
    '<dirijen_widget title="Checkout" count="2">\n  <widget-image path=".ansambel/attachments/att_1-shot.png" />\n</dirijen_widget>';
  const ref = buildPromptReference({
    kind: 'widget',
    label: 'Checkout',
    detail: 'Checkout · https://example.com/checkout',
    path: '.ansambel/attachments/att_1-shot.png',
    serialized,
    data: { title: 'Checkout', count: 2, previewUrl: '/api/attachments/att_1' },
  });
  assert.ok(ref);
  assert.equal(ref.kind, 'widget');
  assert.equal(ref.name, 'Checkout');
  assert.equal(ref.token, '@widget:Checkout');
  assert.equal(ref.serialized, serialized);
  assert.deepEqual(ref.data, {
    title: 'Checkout',
    count: 2,
    previewUrl: '/api/attachments/att_1',
  });
  assert.match(composePromptWithReferences('check it', [ref]), /<dirijen_widget/);
  assert.equal(
    buildPromptReference({ kind: 'widget', label: ' ', path: '', serialized, data: { a: 1 } }),
    null,
  );
});

test('session references build an @session: token with excerpt and round-trip through compose', () => {
  const ref = buildPromptReference({
    kind: 'session',
    label: 'Fix auth bug',
    sessionId: 'ses_example123',
    adapterId: 'adapter-example',
    excerpt: 'Decided to rotate the token store.',
  });
  assert.ok(ref);
  assert.equal(ref.kind, 'session');
  assert.equal(ref.name, 'Fix auth bug');
  assert.equal(ref.token, '@session:Fix auth bug');
  assert.equal(ref.path, 'Fix auth bug');
  assert.equal(ref.sessionId, 'ses_example123');
  assert.equal(ref.adapterId, 'adapter-example');
  assert.equal(ref.excerpt, 'Decided to rotate the token store.');
  assert.equal(ref.snippet, 'Decided to rotate the token store.');
  assert.match(ref.detail, /^Fix auth bug \(session ses_example123, adapter-example\)$/);
  assert.match(ref.serialized, /Decided to rotate the token store\./);

  const inserted = insertReferenceToken('Continue', ref, 8);
  assert.equal(inserted.text, 'Continue @session:Fix auth bug ');

  const composed = composePromptWithReferences(inserted.text, [ref]);
  assert.match(
    composed,
    /^Continue Fix auth bug\n\nFix auth bug \(session ses_example123, adapter-example\)/,
  );
  assert.match(composed, /Decided to rotate the token store\./);
  // The bare `@session:` token never survives into the composed prompt.
  assert.ok(!composed.includes('@session:'));

  const removed = removeReferenceToken(inserted.text, ref);
  assert.equal(removed.trim(), 'Continue');
});

test('session references require a sessionId and carry no excerpt when none is given', () => {
  assert.equal(buildPromptReference({ kind: 'session', label: 'No pointer' }), null);
  assert.equal(buildPromptReference({ kind: 'session', label: 'Blank pointer', sessionId: '  ' }), null);
  const bare = buildPromptReference({
    kind: 'session',
    label: 'Bare mention',
    name: 'Bare',
    sessionId: 'ses_bare',
  });
  assert.ok(bare);
  assert.equal(bare.name, 'Bare');
  assert.equal(bare.excerpt, undefined);
  assert.equal(bare.adapterId, undefined);
  assert.equal(bare.serialized, 'Bare mention (session ses_bare)');
  assert.equal(
    composePromptWithReferences('Bare mention', [bare]),
    'Bare mention\n\nBare mention (session ses_bare)',
  );
});

test('session references uniquify tokens and keep file references unchanged', () => {
  const first = buildPromptReference({
    kind: 'session',
    label: 'Same title',
    sessionId: 'ses_one',
  });
  const second = buildPromptReference({
    kind: 'session',
    label: 'Same title',
    sessionId: 'ses_two',
  });
  assert.ok(first && second);
  const unique = uniqueReference([first], second);
  assert.equal(unique.token, '@session:Same title#2');

  const fileRef = buildPromptReference({
    kind: 'file',
    label: '/repo/src/app.ts',
    range: { start: 10, end: 12 },
  });
  assert.ok(fileRef);
  assert.equal(fileRef.token, '@app.ts:10-12');
  assert.equal(fileRef.sessionId, undefined);
});

test('moveReferenceToken relocates an inline mention cleanly without duplicating it', () => {
  const fileRef = buildPromptReference({
    kind: 'selection',
    label: '/workspace/src/app.ts',
    range: { start: 4, end: 9 },
    text: 'const x = 1;',
  });
  assert.ok(fileRef);

  const inserted = moveReferenceToken('Compare and fix', fileRef, 7);
  assert.equal(inserted.text, 'Compare @app.ts:4-9 and fix');

  // Move it from the middle to the end.
  const movedEnd = moveReferenceToken(inserted.text, fileRef, inserted.text.length);
  assert.equal(movedEnd.text, 'Compare and fix @app.ts:4-9 ');

  // Move it back to the start.
  const movedStart = moveReferenceToken(movedEnd.text, fileRef, 0);
  assert.equal(movedStart.text.trimEnd(), '@app.ts:4-9 Compare and fix');
});

test('orderPromptReferences and formatPromptReferencesContext honor inline order and format structured context', () => {
  const first = buildPromptReference({
    kind: 'file',
    label: '/workspace/src/first.ts',
  });
  const second = buildPromptReference({
    kind: 'selection',
    label: '/workspace/src/second.ts',
    range: { start: 10, end: 12 },
    text: 'export function run() {}',
  });
  const sessionRef = buildPromptReference({
    kind: 'session',
    label: 'Prior work',
    sessionId: 'ses_1',
  });
  assert.ok(first && second && sessionRef);

  assert.equal(relativeReferencePath('/workspace/src/second.ts', '/workspace'), 'src/second.ts');

  // Inline `second` before `first` in the prompt orders `[1] second` before `[2] first`.
  const ordered = orderPromptReferences('Inspect @second.ts:10-12 and @first.ts', [
    first,
    sessionRef,
    second,
  ]);
  assert.deepEqual(
    ordered.map((r) => r.id),
    [second.id, first.id, sessionRef.id],
  );

  const formatted = formatPromptReferencesContext(ordered, { cwd: '/workspace' });
  assert.ok(formatted);
  assert.match(
    formatted,
    /^<dirijen_referenced_context note="[^"]+">\n<reference index="1" kind="selection" name="second\.ts:10-12" path="src\/second\.ts" absolute-path="[^"]+" start="10" end="12">\n\[1\] Code selection: src\/second\.ts:10-12/,
  );
  assert.match(
    formatted,
    /<reference index="2" kind="file" name="first\.ts" path="src\/first\.ts" absolute-path="[^"]+">/,
  );
  assert.match(formatted, /export function run\(\) \{\}/);
  assert.match(formatted, /\[2\] File: src\/first\.ts/);
  assert.doesNotMatch(formatted, /Prior work/);
});

test('directory references preserve trailing slashes, dedupe, and serialize as folder context', () => {
  const directory = buildPromptReference({
    kind: 'directory',
    label: '/workspace/repo/src/',
    name: 'src/',
    token: '@src/',
  });
  assert.ok(directory);
  assert.equal(directory.kind, 'directory');
  assert.equal(directory.name, 'src/');
  assert.equal(directory.token, '@src/');
  assert.equal(relativeReferencePath('/workspace/repo/src/', '/workspace/repo'), 'src/');
  assert.equal(relativeReferencePath('/workspace/repo/src//', '/workspace/repo'), 'src/');
  assert.equal(relativeReferencePath('/workspace/repo/', '/workspace/repo'), 'repo/');

  const derived = buildPromptReference({ kind: 'directory', label: '/workspace/repo/docs/' });
  assert.ok(derived);
  assert.equal(derived.name, 'docs/');
  assert.equal(derived.token, '@docs/');

  const unique = uniqueReference([directory], directory);
  assert.equal(unique.token, '@src/#2');
  const composed = composePromptWithReferences('Inspect @src/ carefully', [directory]);
  assert.match(composed, /^Inspect src\/ carefully/);
  assert.doesNotMatch(composed, /@src\//);

  const context = formatPromptReferencesContext(
    [
      directory,
      {
        ...directory,
        id: 'dir_nested',
        name: 'composer/',
        path: '/workspace/repo/src/client/composer/',
        token: '@src/client/composer/',
      },
    ],
    { cwd: '/workspace/repo' },
  );
  assert.ok(context);
  assert.match(context, /folders/);
  assert.match(
    context,
    /<reference index="1" kind="directory" name="src\/" path="src\/" absolute-path="\/workspace\/repo\/src\/">/,
  );
  assert.match(context, /\[1\] Directory: src\//);
  assert.match(context, /\[2\] Directory: src\/client\/composer\//);
  assert.doesNotMatch(context, /\/\//);
});

test('segmentPromptText splits inline prose and multiple mention kinds in exact order', () => {
  const fileRef = buildPromptReference({
    kind: 'file',
    label: '/workspace/src/app.ts',
    token: '@src/app.ts',
  });
  const sessionRef = buildPromptReference({
    kind: 'session',
    label: 'Auth bug',
    sessionId: 'ses_7',
    token: '@session:Auth-bug',
  });
  assert.ok(fileRef && sessionRef);
  const segs = segmentPromptText('i want this @src/app.ts and @session:Auth-bug to be clean', [
    sessionRef,
    fileRef,
  ]);
  assert.deepEqual(
    segs.map((s) => (s.kind === 'text' ? ['text', s.text] : ['ref', s.reference.id])),
    [
      ['text', 'i want this '],
      ['ref', fileRef.id],
      ['text', ' and '],
      ['ref', sessionRef.id],
      ['text', ' to be clean'],
    ],
  );
});

test('built-in prompt-reference kinds match the declarative table and registry', () => {
  const documented = [
    'file',
    'directory',
    'selection',
    'git-diff',
    'session',
    'agent-session',
    'agent-profile',
    'plugin',
    'recipe',
  ];
  assert.deepEqual(
    BUILTIN_PROMPT_REFERENCE_KINDS.map((spec) => spec.kind),
    documented,
  );
  const registeredBuiltins = listPromptReferenceKinds()
    .map((spec) => spec.kind)
    .filter((kind) => documented.includes(kind));
  assert.deepEqual(registeredBuiltins, documented);
  assert.equal(getPromptReferenceKind('file')?.label, 'File');
  assert.equal(getPromptReferenceKind('directory')?.label, 'Directory');
  assert.equal(getPromptReferenceKind('selection')?.label, 'Code selection');
  assert.equal(getPromptReferenceKind('git-diff')?.label, 'Git diff');
  assert.equal(getPromptReferenceKind('session')?.label, 'Session');
  assert.equal(getPromptReferenceKind('agent-session')?.label, 'Agent session');
  assert.equal(getPromptReferenceKind('agent-profile')?.label, 'Agent profile');
  assert.equal(getPromptReferenceKind('plugin')?.label, 'Plugin');
  assert.equal(getPromptReferenceKind('recipe')?.label, 'Recipe');
  for (const kind of ['file', 'directory', 'selection', 'git-diff']) {
    assert.ok(getPromptReferenceKind(kind)?.context, `${kind} formats referenced context`);
  }
  for (const kind of ['session', 'agent-session', 'agent-profile', 'plugin', 'recipe']) {
    assert.equal(getPromptReferenceKind(kind)?.context, undefined);
  }
  assert.equal(isCoordinationTargetReference({ kind: 'plugin' }), false);
  assert.equal(isCoordinationTargetReference({ kind: 'recipe' }), false);
  assert.equal(isCoordinationTargetReference({ kind: 'agent-session' }), true);
  assert.equal(isCoordinationTargetReference({ kind: 'agent-profile' }), true);
  assert.equal(isCoordinationTargetReference({ kind: 'session' }), false);
  assert.equal(isCoordinationTargetReference({ kind: 'file' }), false);
});

test('all built-in prompt-reference kinds round-trip through wire parsing with specialized fields', () => {
  const refs = [
    buildPromptReference({
      kind: 'file',
      label: '/workspace/src/app.ts',
      range: { start: 2, end: 4 },
      context: 'main',
      text: 'const x = 1;',
    }),
    buildPromptReference({
      kind: 'directory',
      label: '/workspace/src/',
      name: 'src/',
      token: '@src/',
    }),
    buildPromptReference({
      kind: 'selection',
      label: '/workspace/src/app.ts',
      range: { start: 1, end: 2 },
      text: 'const x = 1;',
    }),
    buildPromptReference({
      kind: 'git-diff',
      label: '/workspace/src/app.ts',
      path: 'src/app.ts',
      context: 'main',
      text: '+++ b/src/app.ts',
    }),
    buildPromptReference({
      kind: 'session',
      label: 'Prior',
      sessionId: 'ses_1',
      adapterId: 'adapter-a',
      excerpt: 'Decided to rotate the token store.',
    }),
    buildPromptReference({
      kind: 'agent-session',
      label: 'Worker',
      sessionId: 'ses_2',
      adapterId: 'adapter-b',
      agentOptions: { role: 'coder', autoSettle: 'on_turn_end' },
    }),
    buildPromptReference({
      kind: 'agent-profile',
      label: 'Planner',
      profileId: 'profile-1',
      adapterId: 'adapter-c',
      model: 'model-1',
      costTier: 'frontier',
      agentOptions: {
        workspaceMode: 'isolated',
        dependsOn: ['b', 'a', 'a'],
        includeDirty: false,
        maxCostTier: 'standard',
      },
    }),
  ];
  for (const ref of refs) {
    assert.ok(ref, `build failed for ${refs.indexOf(ref)}`);
    const parsed = parsePromptReferenceWire({ ...ref });
    assert.ok(parsed, `wire round-trip failed for ${ref.kind}`);
    assert.equal(parsed.kind, ref.kind);
    assert.equal(parsed.id, ref.id);
    assert.equal(parsed.name, ref.name);
    assert.equal(parsed.path, ref.path);
    assert.equal(parsed.detail, ref.detail);
    assert.equal(parsed.token, ref.token);
    assert.equal(parsed.serialized, ref.serialized);
    assert.deepEqual(parsed.range, ref.range);
    assert.equal(parsed.snippet, ref.snippet);
    assert.equal(parsed.context, ref.context);
  }

  const session = parsePromptReferenceWire({ ...refs[4]! });
  assert.equal(session?.sessionId, 'ses_1');
  assert.equal(session?.adapterId, 'adapter-a');
  assert.equal(session?.excerpt, 'Decided to rotate the token store.');

  const agentSession = parsePromptReferenceWire({ ...refs[5]! });
  assert.equal(agentSession?.sessionId, 'ses_2');
  assert.equal(agentSession?.adapterId, 'adapter-b');
  assert.deepEqual(agentSession?.agentOptions, { role: 'coder', autoSettle: 'on_turn_end' });

  const agentProfile = parsePromptReferenceWire({ ...refs[6]! });
  assert.equal(agentProfile?.profileId, 'profile-1');
  assert.equal(agentProfile?.adapterId, 'adapter-c');
  assert.equal(agentProfile?.model, 'model-1');
  assert.equal(agentProfile?.costTier, 'frontier');
  assert.deepEqual(agentProfile?.agentOptions, refs[6]?.agentOptions);

  const sessionFallback = parsePromptReferenceWire({
    kind: 'session',
    id: 's-fallback',
    name: 'Prev',
    sessionId: 'ses_9',
  });
  assert.ok(sessionFallback);
  assert.equal(sessionFallback.path, 'Prev');
  assert.equal(sessionFallback.sessionId, 'ses_9');

  assert.equal(parsePromptReferenceWire({ kind: 'session', id: 's', name: 'P', path: 'P' }), null);
  assert.equal(
    parsePromptReferenceWire({ kind: 'agent-session', id: 's', name: 'W', path: 'W', sessionId: '  ' }),
    null,
  );
  assert.equal(
    parsePromptReferenceWire({ kind: 'agent-profile', id: 's', name: 'P', path: 'P', profileId: '' }),
    null,
  );
  assert.equal(
    parsePromptReferenceWire({
      kind: 'agent-profile',
      id: 's',
      name: 'P',
      path: 'P',
      profileId: 'prof',
      costTier: 'bogus',
    }),
    null,
  );
  assert.equal(
    parsePromptReferenceWire({
      kind: 'agent-profile',
      id: 's',
      name: 'P',
      path: 'P',
      profileId: 'prof',
      agentOptions: { workspaceMode: 'bogus' },
    }),
    null,
  );
});

test('context formatting covers every file-like built-in and skips session/agent targets', () => {
  const refs = [
    buildPromptReference({ kind: 'file', label: '/workspace/src/app.ts' }),
    buildPromptReference({ kind: 'directory', label: '/workspace/src/' }),
    buildPromptReference({ kind: 'selection', label: '/workspace/src/app.ts', range: { start: 1, end: 2 } }),
    buildPromptReference({
      kind: 'git-diff',
      label: '/workspace/src/app.ts',
      path: 'src/app.ts',
      context: 'main',
    }),
    buildPromptReference({ kind: 'session', label: 'Prior', sessionId: 'ses_1' }),
    buildPromptReference({ kind: 'agent-session', label: 'Worker', sessionId: 'ses_2' }),
    buildPromptReference({ kind: 'agent-profile', label: 'Planner', profileId: 'profile-1' }),
  ];
  const formatted = formatPromptReferencesContext(refs, { cwd: '/workspace' });
  assert.ok(formatted);
  assert.match(formatted, /\[1\] File: src\/app\.ts/);
  assert.match(formatted, /\[2\] Directory: src\//);
  assert.match(formatted, /\[3\] Code selection: src\/app\.ts:1-2/);
  assert.match(formatted, /\[4\] Git diff: src\/app\.ts/);
  assert.doesNotMatch(formatted, /Prior|Worker|Planner/);
});

test('legacy block recovery keeps working with the table-driven built-in registry', () => {
  const block = createDirijenBlockPrompt('p3_recovery');
  block.custom('mention', { attributes: { name: 'a.md' } });
  const dispose = registerPromptReferenceKind({
    kind: 'p3-annotation',
    label: 'P3 annotation',
    blockSlug: 'p3_recovery',
    recoverFromBlock: (parsed) => {
      const name = parsed.children[0]?.attributes['name'];
      return name ? { name, path: `notes/${name}` } : null;
    },
  });
  try {
    const recovered = recoverPromptReferencesFromText(`hello ${block.render()} world`);
    assert.equal(recovered.references.length, 1);
    assert.equal(recovered.references[0]?.kind, 'p3-annotation');
    assert.equal(recovered.references[0]?.path, 'notes/a.md');
    assert.equal(recovered.references[0]?.id.startsWith('serialized-p3-annotation-'), true);
    assert.doesNotMatch(recovered.text, /<dirijen_p3_recovery/);
  } finally {
    dispose();
  }
  const afterDispose = recoverPromptReferencesFromText(`hello ${block.render()} world`);
  assert.equal(afterDispose.references.length, 0);
  assert.match(afterDispose.text, /<dirijen_p3_recovery/);
});

test('mention-block note constants stay ultra-slim and keep their required prefixes', () => {
  const notes = [COORDINATION_MENTIONS_NOTE, PLUGIN_MENTIONS_NOTE, PLUGIN_INDEX_NOTE, RECIPE_MENTION_NOTE];
  for (const note of notes) {
    assert.ok(note.length <= 95, `mention note too large (${note.length}): ${note}`);
  }
  assert.ok(COORDINATION_MENTIONS_NOTE.startsWith('Delegation mentions from the user.'));
  assert.match(COORDINATION_MENTIONS_NOTE, /dirijen-agent/);
  assert.match(PLUGIN_MENTIONS_NOTE, /plugin_guide\/plugin_execute/);
  assert.match(PLUGIN_INDEX_NOTE, /plugin_guide\/plugin_execute/);
  assert.match(RECIPE_MENTION_NOTE, /recipe/i);
});

test('plugin and recipe mention blocks round-trip with canonical attributes', () => {
  const pluginBlock = renderPluginMentionsBlock([
    { id: 'kanban', scope: 'turn', mode: 'read-write', tools: ['board_get', 'task_create'] },
    { id: 'notes', scope: 'session', mode: 'read-only' },
  ]);
  assert.match(pluginBlock, /^<dirijen_plugin_mentions note="[^"]+">/);
  assert.match(pluginBlock, /<plugin id="kanban" scope="turn" mode="read-write"/);
  assert.match(pluginBlock, /tools="board_get, task_create"/);
  assert.match(pluginBlock, /ref="plugin:kanban"/);
  const parsedPlugins = parsePluginMentionsBlock(pluginBlock);
  assert.ok(parsedPlugins);
  assert.deepEqual(parsedPlugins.entries, [
    {
      id: 'kanban',
      scope: 'turn',
      mode: 'read-write',
      tools: ['board_get', 'task_create'],
      ref: 'plugin:kanban',
    },
    { id: 'notes', scope: 'session', mode: 'read-only', ref: 'plugin:notes' },
  ]);
  assert.equal(
    parsePluginMentionsBlock(
      '<dirijen_plugin_mentions><plugin id="Bad" scope="turn" mode="read-write" /></dirijen_plugin_mentions>',
    ),
    null,
  );
  assert.equal(renderPluginMentionsBlock([]), '');

  const recipeBlock = renderRecipeMentionBlock({
    id: 'security-audit',
    source: 'user',
    version: '1',
    skill: 'dirijen-recipe-security-audit',
    digest: '9f4b',
    phases: ['scoping', 'closed'],
  });
  assert.match(recipeBlock, /^<dirijen_recipe_mention note="[^"]+">/);
  assert.match(recipeBlock, /<recipe id="security-audit" source="user" version="1"/);
  assert.match(recipeBlock, /phases="scoping,closed"/);
  assert.match(recipeBlock, /ref="recipe:security-audit"/);
  const parsedRecipe = parseRecipeMentionBlock(recipeBlock);
  assert.ok(parsedRecipe);
  assert.deepEqual(parsedRecipe.entry, {
    id: 'security-audit',
    source: 'user',
    version: '1',
    skill: 'dirijen-recipe-security-audit',
    digest: '9f4b',
    phases: ['scoping', 'closed'],
    ref: 'recipe:security-audit',
  });
  assert.equal(
    parseRecipeMentionBlock(
      '<dirijen_recipe_mention><recipe id="x" source="user" version="1" skill="s" digest="d" phases="scoping,open" /></dirijen_recipe_mention>',
    ),
    null,
    'a recipe mention must include the terminal closed phase',
  );
});

test('plugin and recipe prompt references validate wire data and stay out of referenced context', () => {
  const pluginRef = buildPluginMentionReference({
    id: 'kanban',
    name: 'Kanban',
    tools: ['board_get', 'task_create'],
  });
  assert.ok(pluginRef);
  assert.equal(pluginRef.kind, 'plugin');
  assert.equal(pluginRef.token, '@plugin:kanban');
  assert.match(pluginRef.serialized, /<dirijen_plugin_mentions/);
  assert.deepEqual(pluginRef.data, {
    pluginId: 'kanban',
    scope: 'turn',
    mode: 'read-write',
    tools: ['board_get', 'task_create'],
  });
  const parsedPlugin = parsePromptReferenceWire(pluginRef as unknown as Record<string, unknown>);
  assert.ok(parsedPlugin);
  assert.equal(parsedPlugin.kind, 'plugin');
  assert.deepEqual(parsedPlugin.data, pluginRef.data);
  assert.equal(
    parsePromptReferenceWire({
      kind: 'plugin',
      id: 'bad',
      name: 'Bad',
      data: { pluginId: 'Bad Id', scope: 'turn', mode: 'read-write' },
    }),
    null,
  );

  const recipeRef = buildRecipeMentionReference({
    id: 'security-audit',
    name: 'Security Audit',
    source: 'user',
    phases: ['scoping', 'closed'],
  });
  assert.ok(recipeRef);
  assert.equal(recipeRef.kind, 'recipe');
  assert.equal(recipeRef.token, '@recipe:security-audit');
  assert.equal(recipeRef.path, 'security-audit');
  const parsedRecipe = parsePromptReferenceWire(recipeRef as unknown as Record<string, unknown>);
  assert.ok(parsedRecipe);
  assert.equal(parsedRecipe.kind, 'recipe');
  assert.equal(parsedRecipe.data?.['recipeId'], 'security-audit');
  assert.equal(
    parsePromptReferenceWire({
      kind: 'recipe',
      id: 'bad',
      name: 'Bad',
      data: { recipeId: 'Invalid ID' },
    }),
    null,
  );
  assert.equal(
    formatPromptReferencesContext([pluginRef, recipeRef], { cwd: '/workspace' }),
    undefined,
    'plugin/recipe references compile into dedicated mention blocks, not referenced_context',
  );
});
