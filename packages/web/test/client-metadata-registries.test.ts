/**
 * Metadata registry contracts for settings sections/gallery/tools/panels/icons.
 * These are pure/headless checks: adding a descriptor or kind should only need
 * a registry entry, not scattered id switches or icon tables.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LAYER_RANK, pluginLayerRank } from '@dirijen/web-sdk';
import {
  COORD_JOURNAL_FORMATTERS,
  COORD_MESSAGE_KIND_META,
  coordinationEventFormatterFor,
  messageKindMeta,
  PARTICIPANT_STATE_META,
  participantStateMeta,
} from '../src/client/coordination/registry.ts';
import {
  COORD_JOURNAL_FORMATTERS as CORE_FORMATTERS,
  COORD_MESSAGE_KIND_META as CORE_KIND_META,
  PARTICIPANT_STATE_META as CORE_STATE_META,
} from '../src/client/coordination/registry-core.ts';
import {
  GALLERY_COMPONENT_FILES,
  GALLERY_PRIMITIVE_FILES,
  GALLERY_SECTIONS,
  GALLERY_WORKSPACE_SECTIONS,
  gallerySectionById,
  gallerySectionMatchesKeywords,
  gallerySectionTabLabel,
} from '../src/client/gallery/gallery-sections.tsx';
import { HARNESS_MARKS_KEYWORDS, WORKSPACE_KEYWORDS } from '../src/client/gallery/gallery-workspace.tsx';
import {
  BUILTIN_SETTINGS_SECTION_IDS,
  BUILTIN_SETTINGS_SECTIONS,
  DEFAULT_SETTINGS_SECTION_ID,
  SETTINGS_SECTION_IDS,
  settingsSectionFrameMode,
  settingsSectionSelected,
} from '../src/client/lib/settings-sections.ts';
import { openFileSignal, openGitDiffSignal } from '../src/client/lib/shell-signals.ts';
import { panelSignalTargets, subscribePanelSignals } from '../src/client/panels/panel-signals.ts';
import { defaultInspectorPanels } from '../src/client/panels/registry.tsx';
import {
  HARNESS_TOOL_KINDS,
  harnessToolKindGroupLabel,
  harnessToolKindLabel,
  integrationStatusNeedsWork,
  orderHarnessToolKinds,
} from '../src/client/settings/harness-tool-kinds.ts';
import { openSettings } from '../src/client/settings/settings-navigation.ts';

test('settings section registry exposes ids and openSettings targets built-in or plugin sections', () => {
  assert.equal(DEFAULT_SETTINGS_SECTION_ID, SETTINGS_SECTION_IDS.general);
  assert.deepEqual(Object.values(SETTINGS_SECTION_IDS), [...BUILTIN_SETTINGS_SECTION_IDS]);
  assert.equal(BUILTIN_SETTINGS_SECTIONS.length, 9);
  assert.equal(settingsSectionFrameMode(SETTINGS_SECTION_IDS.harnesses), 'self');
  assert.equal(settingsSectionFrameMode(SETTINGS_SECTION_IDS.plugins), 'self');
  assert.equal(settingsSectionFrameMode(SETTINGS_SECTION_IDS.general), 'overridable');
  assert.equal(settingsSectionFrameMode('plugin:custom'), 'overridable');
  assert.equal(
    settingsSectionSelected(BUILTIN_SETTINGS_SECTIONS, 'missing')?.id,
    DEFAULT_SETTINGS_SECTION_ID,
  );
  assert.equal(settingsSectionSelected([], 'general'), undefined);

  const calls: string[] = [];
  const target = {
    openSettingsSection(section: string): void {
      calls.push(section);
    },
  };
  assert.equal(openSettings(undefined, target), true);
  assert.equal(openSettings(SETTINGS_SECTION_IDS.policy, target), true);
  assert.equal(openSettings('plugin:custom', target), true);
  assert.deepEqual(calls, [DEFAULT_SETTINGS_SECTION_ID, 'policy', 'plugin:custom']);
});

test('settings-layer precedence reuses the shared web-sdk layer rank', () => {
  const ordered = ['kernel', 'builtin', 'harness', 'user', 'override'] as const;
  assert.deepEqual(
    ordered.map((layer) => pluginLayerRank(layer)),
    [0, 1, 2, 3, 4],
  );
  assert.equal(pluginLayerRank('unknown'), LAYER_RANK.user);
  assert.ok(pluginLayerRank('builtin') < pluginLayerRank('user'));
});

test('gallery registry drives tabs, counts, keywords, and All-tab harness search', () => {
  assert.deepEqual(
    GALLERY_SECTIONS.map((section) => section.id),
    ['all', 'foundations', 'primitives', 'components', 'composed', 'templates', 'workspace'],
  );
  const all = gallerySectionById('all');
  const foundations = gallerySectionById('foundations');
  assert.ok(all !== undefined);
  assert.ok(foundations !== undefined);
  assert.ok(all.keywords.includes(HARNESS_MARKS_KEYWORDS));
  assert.ok(foundations.keywords.includes(HARNESS_MARKS_KEYWORDS));
  assert.equal(gallerySectionMatchesKeywords(all, 'glyph'), true);
  assert.equal(gallerySectionMatchesKeywords(foundations, 'glyph'), true);
  assert.equal(gallerySectionMatchesKeywords(all, ''), true);
  assert.equal(gallerySectionMatchesKeywords(all, 'not-a-gallery-keyword'), false);

  const labels = Object.fromEntries(
    GALLERY_SECTIONS.map((section) => [section.id, gallerySectionTabLabel(section)]),
  );
  assert.equal(labels['all'], 'All');
  assert.equal(labels['foundations'], 'Foundations');
  assert.equal(labels['primitives'], `Primitives (${GALLERY_PRIMITIVE_FILES.length})`);
  assert.equal(labels['components'], `Reusable (${GALLERY_COMPONENT_FILES.length})`);
  assert.equal(labels['composed'], 'Composed');
  assert.equal(labels['templates'], 'Templates');
  assert.equal(labels['workspace'], `Workspace (${GALLERY_WORKSPACE_SECTIONS.length})`);
  assert.equal(gallerySectionById('workspace')?.keywords, WORKSPACE_KEYWORDS);
});

test('harness tool kind metadata drives labels, ordering, and the needs-work predicate', () => {
  assert.deepEqual(
    HARNESS_TOOL_KINDS.map((kind) => kind.id),
    ['mcp', 'skill'],
  );
  assert.equal(harnessToolKindLabel('mcp'), 'MCP');
  assert.equal(harnessToolKindLabel('skill'), 'Skill');
  assert.equal(harnessToolKindGroupLabel('skill'), 'Skills');
  assert.equal(harnessToolKindLabel('future-kind'), 'FUTURE-KIND');
  assert.equal(harnessToolKindLabel(''), 'Other');
  assert.deepEqual(orderHarnessToolKinds(['zeta', 'skill', 'alpha', 'mcp']), [
    'mcp',
    'skill',
    'alpha',
    'zeta',
  ]);

  const base = { id: 'tool', kind: 'skill', installed: true, supported: true } as const;
  assert.equal(integrationStatusNeedsWork(undefined), false);
  assert.equal(integrationStatusNeedsWork(base), false);
  assert.equal(integrationStatusNeedsWork({ ...base, installed: false }), true);
  assert.equal(integrationStatusNeedsWork({ ...base, upToDate: false }), true);
  assert.equal(integrationStatusNeedsWork({ ...base, detail: 'needs config' }), true);
  assert.equal(integrationStatusNeedsWork({ ...base, supported: false, installed: false }), false);
});

test('inspector panels declare signal targets as metadata and subscribe through the registry', () => {
  const files = defaultInspectorPanels.find((panel) => panel.id === 'files');
  const git = defaultInspectorPanels.find((panel) => panel.id === 'git');
  assert.ok(files?.signalTargets?.includes(openFileSignal));
  assert.ok(git?.signalTargets?.includes(openGitDiffSignal));

  const targets = panelSignalTargets(defaultInspectorPanels);
  assert.ok(targets.some((target) => target.panelId === 'files' && target.signal === openFileSignal));
  assert.ok(targets.some((target) => target.panelId === 'git' && target.signal === openGitDiffSignal));

  const listeners = new Map<string, () => void>();
  const fakePanel = (id: string) => ({
    id,
    signalTargets: [
      {
        subscribe(listener: () => void): () => void {
          listeners.set(id, listener);
          return () => {
            listeners.delete(id);
          };
        },
      },
    ],
  });
  const selected: string[] = [];
  const stop = subscribePanelSignals([fakePanel('alpha'), fakePanel('beta')], (panelId) =>
    selected.push(panelId),
  );
  listeners.get('beta')?.();
  listeners.get('alpha')?.();
  assert.deepEqual(selected, ['beta', 'alpha']);
  stop();
  assert.equal(listeners.size, 0);
});

test('coordination icons cover every core id and fall back explicitly for unknown values', () => {
  for (const state of Object.keys(CORE_STATE_META)) {
    assert.ok(PARTICIPANT_STATE_META[state]?.icon !== undefined, `missing icon for state ${state}`);
  }
  for (const kind of Object.keys(CORE_KIND_META)) {
    assert.ok(COORD_MESSAGE_KIND_META[kind]?.icon !== undefined, `missing icon for kind ${kind}`);
  }
  for (const formatter of CORE_FORMATTERS) {
    const icon = COORD_JOURNAL_FORMATTERS.find((entry) => entry.id === formatter.id)?.icon;
    assert.ok(icon !== undefined, `missing icon for formatter ${formatter.id}`);
  }
  assert.ok(participantStateMeta('unknown.state').icon !== undefined);
  assert.ok(messageKindMeta('custom.kind').icon !== undefined);
  assert.ok(participantStateMeta('').icon !== undefined);
  assert.ok(messageKindMeta('').icon !== undefined);
  assert.ok(coordinationEventFormatterFor('generic.unknown').icon !== undefined);
  assert.ok(coordinationEventFormatterFor('recipe.workflow.step.started').icon !== undefined);
});
