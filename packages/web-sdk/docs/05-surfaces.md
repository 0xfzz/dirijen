# 05 — Plugin surfaces

A surface is a named region of the web UI (screen, panel, dialog, card, row, or toolbar) that a plugin can wrap, replace, or disable. It needs the `ui:override` capability.

## Edit a surface

```tsx
import type { ClientPluginSdk } from '@dirijen/web-sdk/client';

export function activate(sdk: ClientPluginSdk) {
  // Change what the host renders: your props are merged over the host's.
  sdk.ui.wrap('thread.header', ({ Original }) => <Original title="My title" />);
  // Put your own component there instead.
  sdk.ui.replace('sidebar.header', () => <p>My header</p>);
  // Remove it.
  sdk.ui.disable('inspector.launcher');
}
```

- Wrappers nest by `priority`, then plugin layer, then plugin id. `<Original />` with no props renders the host unchanged.
- A replacement receives every prop the host passes, and its own `Original`.
- A render error inside an override is contained and offers to disable the plugin.
- `?safeMode=1` loads the app without non-builtin plugins, so a broken override can always be undone.

## Tiers

| Tier | Props | Change policy |
|---|---|---|
| Stable | Typed in `SurfaceProps` (`@dirijen/web-sdk/contracts`) | Breaking a listed key needs a changeset |
| Experimental (unmarked) | Whatever the host passes, typed as unknown | May change in any release |
| Protected | — | Add-only: slots work, `wrap`/`replace`/`disable` are rejected and reported |

Protection keeps approval prompts and recovery UI truthful: permission, trust and auth cards skip display translators too, and a plugin cannot take over the plugin manager by registering a page or settings section with the same id. It is a guardrail, not a sandbox. Plugins run as same-origin code, and overriding or restyling a *parent* of a protected region can still hide it.

## Catalog

Besides these, each overlay page is `page.<pageId>` and each built-in settings section is `settings.<sectionId>`. `listSurfaces()` returns the same list at run time.

| Area | Surfaces |
|---|---|
| `agents` | `agents.activity`, `agents.activityFilters`, `agents.activityRow`, `agents.empty`, `agents.facts`, `agents.messageCard`, `agents.participant.dependencies`, `agents.participant.header`, `agents.participant.instructions`, `agents.participant.needsReply`, `agents.participant.report`, `agents.participant.tabs`, `agents.participantTable`, `agents.rawActivityRow`, `agents.run`, `agents.stateConflict`, `agents.stateEditor`, `agents.timeline`, `agents.tree`, `agents.wakeupNotice`, `agents.workspace` |
| `app` | `app.login` (protected), `app.onboarding`, `app.root` |
| `attention` | `attention.card.auth` (protected), `attention.card.form`, `attention.card.generic`, `attention.card.limit`, `attention.card.permission` (protected), `attention.card.plan`, `attention.card.question`, `attention.card.trust` (protected), `attention.inbox`, `attention.inbox.item`, `attention.settled` |
| `commandPalette` | `commandPalette.dialog` |
| `composer` | `composer.addMenu`, `composer.autocomplete`, `composer.contextMeter`, `composer.delegation.bar`, `composer.dock`, `composer.dropZones`, `composer.editor`, `composer.effort`, `composer.followUpActions`, `composer.mentionGroups`, `composer.mentionPalette`, `composer.mentionRow`, `composer.modelChip`, `composer.modelPicker`, `composer.pastPrompts`, `composer.pendingArtifacts`, `composer.pluginMentionFields`, `composer.prompt`, `composer.recipeMentionFields`, `composer.referenceChip`, `composer.referencesBar`, `composer.root` (stable), `composer.secondaryStatus`, `composer.sendControls`, `composer.sessionChoices`, `composer.sessionDetails`, `composer.suggestions`, `composer.targetChips`, `composer.targetConfig`, `composer.targetStrip`, `composer.toolbar` |
| `dialog` | `dialog.cancelAgents`, `dialog.cancelParticipant`, `dialog.closeRun`, `dialog.delegateSession`, `dialog.deleteSession`, `dialog.export`, `dialog.mentionSession`, `dialog.mode`, `dialog.pastPrompts`, `dialog.pluginMention`, `dialog.recipeMention`, `dialog.renameSession`, `dialog.settings` (stable), `dialog.spawnAgent`, `dialog.workspace`, `dialog.worktree` |
| `file` | `file.preview.header` |
| `files` | `files.browser`, `files.directoryRow`, `files.fileRow`, `files.findBar`, `files.mobileBreadcrumb`, `files.mobileFileRow`, `files.mobileFolderRow`, `files.mobileListingState`, `files.optionsMenu`, `files.otherRow`, `files.panel`, `files.panel.layout`, `files.preview`, `files.preview.empty`, `files.searchRow`, `files.zoomControls` |
| `git` | `git.commitChooser`, `git.diff.empty`, `git.diffHeader`, `git.diffView`, `git.fileList`, `git.listState`, `git.panel`, `git.panel.layout`, `git.review.bar`, `git.reviewComment`, `git.reviewEditor`, `git.reviewReference`, `git.scopeChips`, `git.splitDiff`, `git.toolbar`, `git.unifiedDiff` |
| `harnesses` | `harnesses.card`, `harnesses.empty`, `harnesses.installCard`, `harnesses.row` |
| `inspector` | `inspector.agents`, `inspector.agents.activity`, `inspector.agents.detached-runs`, `inspector.agents.detail`, `inspector.agents.footer`, `inspector.agents.header`, `inspector.agents.inbox`, `inspector.agents.menu`, `inspector.agents.run`, `inspector.agents.state`, `inspector.chatDetails`, `inspector.chatDetails.approval`, `inspector.chatDetails.approvalRows`, `inspector.chatDetails.memory`, `inspector.chatDetails.tools`, `inspector.empty.noSession`, `inspector.frame`, `inspector.launcher`, `inspector.logs`, `inspector.overview`, `inspector.panel` (stable), `inspector.panelError` |
| `onboarding` | `onboarding.backdrop`, `onboarding.compactDialogs`, `onboarding.conversationMenu`, `onboarding.effort`, `onboarding.effortFields`, `onboarding.empty`, `onboarding.mode`, `onboarding.modelPopover`, `onboarding.resume`, `onboarding.starters`, `onboarding.subpanel`, `onboarding.targets`, `onboarding.topBar` |
| `pane` | `pane.bar`, `pane.candidateItems`, `pane.dialog`, `pane.emptySlot`, `pane.filledCell`, `pane.grid`, `pane.header`, `pane.layoutMenu`, `pane.pager`, `pane.splitEmpty` |
| `selection` | `selection.mentionAction`, `selection.mentionBar`, `selection.mentionPill` |
| `session` | `session.commands`, `session.config`, `session.contextMeter`, `session.controls`, `session.controlsBody`, `session.details`, `session.effortPicker`, `session.export`, `session.mcpServers`, `session.modelPicker`, `session.modelSearch`, `session.modePicker`, `session.operations`, `session.quota`, `session.rollback` |
| `settings` | `settings.harnesses`, `settings.plugins` (protected), `settings.plugins.agent-access` (protected), `settings.plugins.pane` (protected) |
| `settingsPane` | `settingsPane.appearance`, `settingsPane.coordinationCatalog`, `settingsPane.general`, `settingsPane.nav`, `settingsPane.policy`, `settingsPane.policyAddRules`, `settingsPane.policyExplain`, `settingsPane.policyLoad`, `settingsPane.recall`, `settingsPane.recipePhase`, `settingsPane.recipes`, `settingsPane.search`, `settingsPane.shortcuts`, `settingsPane.titleBar` |
| `shell` | `shell.folderManager`, `shell.folderRecents`, `shell.inspector`, `shell.layout` (stable), `shell.phoneTitle`, `shell.resumeSheet`, `shell.resumeToggle`, `shell.setupSheet`, `shell.sidebar` |
| `sidebar` | `sidebar.compactRow`, `sidebar.empty.panes`, `sidebar.empty.workspaces`, `sidebar.footerMenu`, `sidebar.footerMenuItems`, `sidebar.header`, `sidebar.panes`, `sidebar.paneViews`, `sidebar.savedViews`, `sidebar.session-children`, `sidebar.sessionMenu`, `sidebar.sessionRow`, `sidebar.toolbar`, `sidebar.viewBody`, `sidebar.workspaceGroup`, `sidebar.workspaceMenu`, `sidebar.workspaces` |
| `theme` | `theme.control` |
| `thread` | `thread.actions`, `thread.actionsMenu`, `thread.addToPane`, `thread.backgroundTasks`, `thread.body`, `thread.connectionLost`, `thread.cwdBar`, `thread.emptyCanvas`, `thread.emptyPane`, `thread.folderBranch`, `thread.header` (stable), `thread.header.coordination`, `thread.navToggle`, `thread.pane`, `thread.session`, `thread.title` |
| `transcript` | `transcript.agentMessage`, `transcript.busy`, `transcript.delegatedFrom`, `transcript.delegationCard`, `transcript.delegationRow`, `transcript.earlier`, `transcript.empty` (stable), `transcript.loading`, `transcript.messageRow`, `transcript.openuiBlock`, `transcript.promptReferences`, `transcript.row`, `transcript.sessionMentions`, `transcript.targetChip`, `transcript.toolStepGroup`, `transcript.view` |

## Regions reached another way

Transcript blocks and tool bodies use [display translators and tool renderers](./04-display-ir-and-tooling.md), file previewers use the `file.previewer` extension point, a chat dropped on the composer offers whatever is contributed to `composer.sessionDropAction` (Delegate and Recall are built in), and colours, type and spacing use `sdk.theme`. Text strings and icons have no catalog: replace the surface that shows them.

## Add a surface (host code)

```tsx
export const Panel = defineSurface('area.panel', PanelView);
```

Add the id to the catalog in `src/contracts/surfaces.ts`. `bun run check:surfaces` fails on an exported component that is neither a surface nor listed with a reason in `scripts/surface-exemptions.json`. A surface with nothing registered renders the component directly and adds no DOM.
