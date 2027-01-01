/**
 * The surface catalog: every named UI region a plugin can act on.
 *
 * A surface is wired once with `defineSurface(id, Component)`. Plugins wrap,
 * replace or disable it through `sdk.ui`, and every prop the host passes flows
 * through, so an edited prop on `<Original>` reaches the screen.
 *
 * - **stable** ids have typed props in `SurfaceProps`; breaking one needs a changeset.
 * - **experimental** ids pass the host's own props through and may change.
 * - **protected** ids are add-only: plugins may render beside them through slots,
 *   but not wrap, replace or disable them. This keeps approval and recovery UI
 *   truthful. It is a guardrail, not a sandbox: plugins are same-origin code.
 */
import type { Session, Workspace } from './api.ts';

/** Typed, curated props for stable surfaces. Hosts may pass more than is listed. */
export interface SurfaceProps {
  'composer.root': {
    readonly sessionId?: string | undefined;
    readonly session?: Session | undefined;
    readonly busy?: boolean | undefined;
  };
  'dialog.settings': {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  };
  'inspector.panel': {
    readonly tab: string;
    readonly session?: Session | undefined;
    readonly workspace?: Workspace | undefined;
  };
  'shell.layout': {
    readonly compact: boolean;
    readonly sessionsOpen: boolean;
    readonly detailOpen: boolean;
  };
  'thread.header': {
    readonly session?: Session | undefined;
    readonly title: string;
    readonly compact?: boolean | undefined;
    readonly hidden?: boolean | undefined;
  };
  'transcript.empty': {
    readonly session?: Session | undefined;
    readonly busy?: boolean | undefined;
    readonly branchLabel?: string | null | undefined;
    readonly dirtyCount?: number | undefined;
  };
}

export type StableSurfaceId = keyof SurfaceProps;

/** Ids built at run time: one per overlay page and per settings section. */
type DynamicSurfaceId = `page.${string}` | `settings.${string}`;

const EXPERIMENTAL_SURFACE_IDS = [
  'agents.activity',
  'agents.activityFilters',
  'agents.activityRow',
  'agents.empty',
  'agents.facts',
  'agents.messageCard',
  'agents.participant.dependencies',
  'agents.participant.header',
  'agents.participant.instructions',
  'agents.participant.needsReply',
  'agents.participant.report',
  'agents.participant.tabs',
  'agents.participantTable',
  'agents.rawActivityRow',
  'agents.run',
  'agents.stateConflict',
  'agents.stateEditor',
  'agents.timeline',
  'agents.tree',
  'agents.wakeupNotice',
  'agents.workspace',
  'app.login',
  'app.onboarding',
  'app.root',
  'attention.card.auth',
  'attention.card.form',
  'attention.card.generic',
  'attention.card.limit',
  'attention.card.permission',
  'attention.card.plan',
  'attention.card.question',
  'attention.card.trust',
  'attention.inbox',
  'attention.inbox.item',
  'attention.settled',
  'commandPalette.dialog',
  'composer.addMenu',
  'composer.autocomplete',
  'composer.contextMeter',
  'composer.delegation.bar',
  'composer.dock',
  'composer.dropZones',
  'composer.sessionChoices',
  'composer.editor',
  'composer.effort',
  'composer.followUpActions',
  'composer.mentionGroups',
  'composer.mentionPalette',
  'composer.mentionRow',
  'composer.modelChip',
  'composer.modelPicker',
  'composer.pastPrompts',
  'composer.pendingArtifacts',
  'composer.pluginMentionFields',
  'composer.prompt',
  'composer.recipeMentionFields',
  'composer.referenceChip',
  'composer.referencesBar',
  'composer.secondaryStatus',
  'composer.sendControls',
  'composer.sessionDetails',
  'composer.suggestions',
  'composer.targetChips',
  'composer.targetConfig',
  'composer.targetStrip',
  'composer.toolbar',
  'dialog.cancelAgents',
  'dialog.cancelParticipant',
  'dialog.closeRun',
  'dialog.delegateSession',
  'dialog.deleteSession',
  'dialog.export',
  'dialog.mentionSession',
  'dialog.mode',
  'dialog.pastPrompts',
  'dialog.pluginMention',
  'dialog.recipeMention',
  'dialog.renameSession',
  'dialog.spawnAgent',
  'dialog.workspace',
  'dialog.worktree',
  'file.preview.header',
  'files.browser',
  'files.directoryRow',
  'files.fileRow',
  'files.findBar',
  'files.mobileBreadcrumb',
  'files.mobileFileRow',
  'files.mobileFolderRow',
  'files.mobileListingState',
  'files.optionsMenu',
  'files.otherRow',
  'files.panel',
  'files.panel.layout',
  'files.preview',
  'files.preview.empty',
  'files.searchRow',
  'files.zoomControls',
  'git.commitChooser',
  'git.diff.empty',
  'git.diffHeader',
  'git.diffView',
  'git.fileList',
  'git.listState',
  'git.panel',
  'git.panel.layout',
  'git.review.bar',
  'git.reviewComment',
  'git.reviewEditor',
  'git.reviewReference',
  'git.scopeChips',
  'git.splitDiff',
  'git.toolbar',
  'git.unifiedDiff',
  'harnesses.card',
  'harnesses.empty',
  'harnesses.installCard',
  'harnesses.row',
  'inspector.agents',
  'inspector.agents.activity',
  'inspector.agents.detached-runs',
  'inspector.agents.detail',
  'inspector.agents.footer',
  'inspector.agents.header',
  'inspector.agents.inbox',
  'inspector.agents.menu',
  'inspector.agents.run',
  'inspector.agents.state',
  'inspector.chatDetails',
  'inspector.chatDetails.approval',
  'inspector.chatDetails.approvalRows',
  'inspector.chatDetails.memory',
  'inspector.chatDetails.tools',
  'inspector.empty.noSession',
  'inspector.frame',
  'inspector.launcher',
  'inspector.logs',
  'inspector.overview',
  'inspector.panelError',
  'onboarding.backdrop',
  'onboarding.compactDialogs',
  'onboarding.conversationMenu',
  'onboarding.effort',
  'onboarding.effortFields',
  'onboarding.empty',
  'onboarding.mode',
  'onboarding.modelPopover',
  'onboarding.resume',
  'onboarding.starters',
  'onboarding.subpanel',
  'onboarding.targets',
  'onboarding.topBar',
  'pane.bar',
  'pane.candidateItems',
  'pane.dialog',
  'pane.emptySlot',
  'pane.filledCell',
  'pane.grid',
  'pane.header',
  'pane.layoutMenu',
  'pane.pager',
  'pane.splitEmpty',
  'selection.mentionAction',
  'selection.mentionBar',
  'selection.mentionPill',
  'session.commands',
  'session.config',
  'session.contextMeter',
  'session.controls',
  'session.controlsBody',
  'session.details',
  'session.effortPicker',
  'session.export',
  'session.mcpServers',
  'session.modePicker',
  'session.modelPicker',
  'session.modelSearch',
  'session.operations',
  'session.quota',
  'session.rollback',
  'settings.harnesses',
  'settings.plugins',
  'settings.plugins.agent-access',
  'settings.plugins.pane',
  'settingsPane.appearance',
  'settingsPane.coordinationCatalog',
  'settingsPane.general',
  'settingsPane.nav',
  'settingsPane.policy',
  'settingsPane.policyAddRules',
  'settingsPane.policyExplain',
  'settingsPane.policyLoad',
  'settingsPane.recall',
  'settingsPane.recipePhase',
  'settingsPane.recipes',
  'settingsPane.search',
  'settingsPane.shortcuts',
  'settingsPane.titleBar',
  'shell.folderManager',
  'shell.folderRecents',
  'shell.inspector',
  'shell.phoneTitle',
  'shell.resumeSheet',
  'shell.resumeToggle',
  'shell.setupSheet',
  'shell.sidebar',
  'sidebar.compactRow',
  'sidebar.empty.panes',
  'sidebar.empty.workspaces',
  'sidebar.footerMenu',
  'sidebar.footerMenuItems',
  'sidebar.header',
  'sidebar.paneViews',
  'sidebar.panes',
  'sidebar.savedViews',
  'sidebar.session-children',
  'sidebar.sessionMenu',
  'sidebar.sessionRow',
  'sidebar.toolbar',
  'sidebar.viewBody',
  'sidebar.workspaceGroup',
  'sidebar.workspaceMenu',
  'sidebar.workspaces',
  'theme.control',
  'thread.actions',
  'thread.actionsMenu',
  'thread.addToPane',
  'thread.backgroundTasks',
  'thread.body',
  'thread.connectionLost',
  'thread.cwdBar',
  'thread.emptyCanvas',
  'thread.emptyPane',
  'thread.folderBranch',
  'thread.header.coordination',
  'thread.navToggle',
  'thread.pane',
  'thread.session',
  'thread.title',
  'transcript.busy',
  'transcript.agentMessage',
  'transcript.delegatedFrom',
  'transcript.delegationCard',
  'transcript.delegationRow',
  'transcript.earlier',
  'transcript.loading',
  'transcript.messageRow',
  'transcript.openuiBlock',
  'transcript.promptReferences',
  'transcript.row',
  'transcript.sessionMentions',
  'transcript.targetChip',
  'transcript.toolStepGroup',
  'transcript.view',
] as const;

export type ExperimentalSurfaceId = (typeof EXPERIMENTAL_SURFACE_IDS)[number] | DynamicSurfaceId;

export type SurfaceId = StableSurfaceId | ExperimentalSurfaceId;

const STABLE_SURFACE_IDS = [
  'composer.root',
  'dialog.settings',
  'inspector.panel',
  'shell.layout',
  'thread.header',
  'transcript.empty',
] as const satisfies readonly StableSurfaceId[];

const PROTECTED_SURFACE_IDS: ReadonlySet<string> = new Set([
  'app.login',
  'attention.card.auth',
  'attention.card.permission',
  'attention.card.trust',
  'page.plugins',
  'settings.plugins',
  'settings.plugins.agent-access',
  'settings.plugins.pane',
]);

export interface SurfaceSpec {
  readonly id: string;
  readonly tier: 'stable' | 'experimental';
  readonly protected: boolean;
}

export function isProtectedSurface(id: string): boolean {
  return PROTECTED_SURFACE_IDS.has(id);
}

/** Every fixed surface id. Dynamic `page.*` and `settings.*` ids are not listed. */
export function listSurfaces(): readonly SurfaceSpec[] {
  const spec = (id: string, tier: SurfaceSpec['tier']): SurfaceSpec => ({
    id,
    tier,
    protected: isProtectedSurface(id),
  });
  return [
    ...STABLE_SURFACE_IDS.map((id) => spec(id, 'stable')),
    ...EXPERIMENTAL_SURFACE_IDS.map((id) => spec(id, 'experimental')),
  ].sort((a, b) => a.id.localeCompare(b.id));
}

/** Props a plugin sees for `Id`: typed keys on stable surfaces, open otherwise. */
export type SurfacePropsOf<Id extends string> = Record<string, unknown> &
  (Id extends StableSurfaceId ? SurfaceProps[Id] : unknown);
