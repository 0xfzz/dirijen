import {
  buildPluginMentionReference,
  buildRecipeMentionReference,
  type PromptReference,
} from '@dirijen/web-sdk';
import { AgentAvatar, Button } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import {
  PluginMentionConfigFields,
  RecipeMentionConfigFields,
} from '../composer/mentions/mention-config-fields.tsx';
import { PluginMentionDialog } from '../composer/mentions/plugin-mention-dialog.tsx';
import { RecipeMentionDialog } from '../composer/mentions/recipe-mention-dialog.tsx';
import { ReferenceChipView } from '../composer/reference-chip-view.tsx';
import { AgentAvatarCustomizer } from '../coordination/agent-avatar-customizer.tsx';
import { DelegationBar } from '../coordination/delegation-bar.tsx';
import { DetachedRunsNotice } from '../coordination/detached/detached-runs-notice.tsx';
import { CrewDock } from '../coordination/lifecycle/crew-dock.tsx';
import { CrewGlanceCard } from '../coordination/lifecycle/crew-glance-card.tsx';
import { CrewStoryStripView } from '../coordination/lifecycle/crew-story-strip.tsx';
import { CrewWorld } from '../coordination/lifecycle/crew-world.tsx';
import { buildCrewModel, buildCrewStory } from '../coordination/lifecycle/model.ts';
import { DEFAULT_CREW_PREFERENCES } from '../coordination/lifecycle/preferences.ts';
import { CoordinationTargetChips } from '../coordination/message-target-chips.tsx';
import { RunView } from '../coordination/run-view.tsx';
import { ThreadHeaderCoordinationPillView } from '../coordination/thread-header-pill.tsx';
import type { CoordinationRunHook } from '../coordination/use-coordination-run.ts';
import { CoordinationRecipesPane } from '../settings/coordination-recipes-pane.tsx';
import { SettingsHostProvider } from '../settings/settings-host.tsx';
import {
  GALLERY_COORDINATION_CATALOG,
  GALLERY_COORDINATION_EVENTS,
  GALLERY_COORDINATION_MESSAGES,
  GALLERY_COORDINATION_PARTICIPANTS,
  GALLERY_SESSION,
  GALLERY_SESSION_ID,
} from './gallery-fixtures.ts';
import { GallerySection } from './gallery-primitives.tsx';
import { client, GalleryViewportFrame, noAnswer } from './gallery-workspace-shared.tsx';

const GALLERY_PLUGIN_MENTION_REFERENCE = buildPluginMentionReference({
  id: 'example-home-camera',
  name: 'Example Home Camera',
  tools: ['status', 'pause'],
  scope: 'session',
  mode: 'read-only',
});

const GALLERY_RECIPE_MENTION_REFERENCE = buildRecipeMentionReference({
  id: 'security-audit',
  name: 'Security Audit',
  source: 'user',
  version: '2',
  phases: ['scoping', 'checks', 'closed'],
  digest: 'b'.repeat(64),
  viewerKind: 'default',
});

const GALLERY_MENTION_REFERENCES: readonly PromptReference[] = [
  ...(GALLERY_PLUGIN_MENTION_REFERENCE !== null ? [GALLERY_PLUGIN_MENTION_REFERENCE] : []),
  ...(GALLERY_RECIPE_MENTION_REFERENCE !== null ? [GALLERY_RECIPE_MENTION_REFERENCE] : []),
];

export function CoordinationSection() {
  const [pluginDialogOpen, setPluginDialogOpen] = useState(false);
  const [recipeDialogOpen, setRecipeDialogOpen] = useState(false);
  const [shownPluginRef, setShownPluginRef] = useState<PromptReference | undefined>(undefined);
  const [shownRecipeRef, setShownRecipeRef] = useState<PromptReference | undefined>(undefined);
  const activePluginRef = shownPluginRef ?? GALLERY_PLUGIN_MENTION_REFERENCE;
  const activeRecipeRef = shownRecipeRef ?? GALLERY_RECIPE_MENTION_REFERENCE;
  const [references, setReferences] = useState<PromptReference[]>([
    {
      id: 'ref-coord-1',
      kind: 'agent-profile',
      name: 'architect',
      detail: 'beta:beta-frontier · Deep architectural review',
      token: '@spawn:architect',
      path: 'agent-profile:architect',
      serialized: '@spawn:architect',
      profileId: 'architect',
      adapterId: 'beta',
      model: 'beta-frontier',
      costTier: 'frontier',
    },
  ]);

  const galleryRun: CoordinationRunHook = {
    sessionId: GALLERY_SESSION_ID,
    rootId: 'part_coord',
    run: null,
    selfParticipant: GALLERY_COORDINATION_PARTICIPANTS[0] ?? null,
    participants: GALLERY_COORDINATION_PARTICIPANTS,
    messages: GALLERY_COORDINATION_MESSAGES,
    stateEntries: [],
    events: GALLERY_COORDINATION_EVENTS,
    headSeq: 2,
    truncated: false,
    pendingAnswerCount: 1,
    loading: false,
    refreshing: false,
    hasLoaded: true,
    error: null,
    store: null,
    refresh: async () => {},
    replyMessage: async () => {},
    sendInstruction: async () => {},
    cancelParticipant: async () => {},
    integrateParticipant: async () => ({ status: 'integrated' }),
    closeRun: async () => {},
    putStateEntry: async () => {},
    deleteStateEntry: async () => true,
    sendChannelMessage: async () => {},
    fetchParticipantDiff: async () => null,
    loadOlder: async () => 0,
  };

  const galleryNow =
    Math.max(
      ...GALLERY_COORDINATION_PARTICIPANTS.map((participant) => participant.updatedAt),
      ...GALLERY_COORDINATION_EVENTS.map((event) => event.ts),
      ...GALLERY_COORDINATION_MESSAGES.map((message) => message.createdAt),
      GALLERY_COORDINATION_PARTICIPANTS[0]?.createdAt ?? 0,
    ) + 2_400;
  const crewModel = buildCrewModel({
    participants: GALLERY_COORDINATION_PARTICIPANTS,
    messages: GALLERY_COORDINATION_MESSAGES,
    events: GALLERY_COORDINATION_EVENTS,
    selfParticipant: GALLERY_COORDINATION_PARTICIPANTS[0] ?? null,
    now: galleryNow,
  });
  const crewStory = buildCrewStory({
    participants: GALLERY_COORDINATION_PARTICIPANTS,
    messages: GALLERY_COORDINATION_MESSAGES,
    events: GALLERY_COORDINATION_EVENTS,
    selfParticipant: GALLERY_COORDINATION_PARTICIPANTS[0] ?? null,
    now: galleryNow,
  });
  const crewInteractions = {
    onSelect: noAnswer,
    onOpenDetails: noAnswer,
    onOpenChat: noAnswer,
    onReply: async () => {},
    onResponded: noAnswer,
  };
  const crewTargets = crewModel.views.map((view) => ({
    id: view.id,
    avatarId: view.avatarId,
    label: view.name,
    roleLabel: view.roleLabel,
  }));
  const crewVisible = crewModel.views.slice(0, 3);
  const crewOverflow = crewModel.views.slice(3);
  const needsView = crewModel.views.find((view) => view.state === 'needs-you') ?? crewModel.views[0];

  return (
    <GallerySection
      id="composed-coordination"
      title="Multi-Agent Coordination"
      description="Header pill, composer delegation bar with frontier approval, transcript chips, responsive Agents inspector, and the agent strip lifecycle surfaces."
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <ThreadHeaderCoordinationPillView
            session={GALLERY_SESSION}
            count={2}
            running={1}
            blocked={1}
            pending={1}
            onOpenPanel={() => {}}
          />
          <CoordinationTargetChips
            sessionId={GALLERY_SESSION_ID}
            targets={GALLERY_COORDINATION_CATALOG.slice(0, 2).map((entry) => ({
              referenceId: `ref-${entry.id}`,
              kind: 'agent-profile',
              label: entry.title,
              name: entry.title,
              profileId: entry.id,
              adapterId: entry.adapterId,
              model: entry.model,
              costTier: entry.costTier,
            }))}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {['architect', 'reviewer', 'builder', 'helper', 'greeter'].map((agentId) => (
            <div
              key={agentId}
              className="flex items-center gap-1.5 rounded-lg border border-border bg-card/60 px-2 py-1"
            >
              <AgentAvatar id={agentId} size={18} animation="idle" />
              <AgentAvatarCustomizer id={agentId} title={agentId} size={20} />
              <span className="type-identifier text-muted-foreground">{agentId}</span>
            </div>
          ))}
        </div>

        <div className="overflow-hidden rounded-xl border border-border">
          <DelegationBar
            references={references}
            issues={[
              {
                referenceId: 'ref-coord-1',
                code: 'FRONTIER_NOT_AUTHORIZED',
                severity: 'warning',
                message: 'Profile “architect” uses frontier cost tier.',
                fix: 'ack-frontier',
              },
            ]}
            onUpdateReference={(id, updater) =>
              setReferences((prev) => prev.map((ref) => (ref.id === id ? updater(ref) : ref)))
            }
            onRemoveReference={(id) => setReferences((prev) => prev.filter((ref) => ref.id !== id))}
          />
        </div>

        <div className="space-y-3 rounded-xl border border-border bg-background p-3">
          <div className="text-ui-xs font-semibold text-foreground">
            Explicit mentions · plugins &amp; recipes
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="xs" onClick={() => setPluginDialogOpen(true)}>
              Mention plugin…
            </Button>
            <Button type="button" variant="outline" size="xs" onClick={() => setRecipeDialogOpen(true)}>
              Select recipe…
            </Button>
          </div>
          <PluginMentionDialog
            open={pluginDialogOpen}
            onOpenChange={setPluginDialogOpen}
            client={client}
            onAddReference={(reference) => setShownPluginRef(reference)}
          />
          <RecipeMentionDialog
            open={recipeDialogOpen}
            onOpenChange={setRecipeDialogOpen}
            client={client}
            cwd={GALLERY_SESSION.cwd}
            onAddReference={(reference) => setShownRecipeRef(reference)}
          />
          <div className="flex flex-wrap items-center gap-2">
            {activePluginRef !== null ? (
              <ReferenceChipView
                refItem={activePluginRef}
                layout="bar"
                cwd={GALLERY_SESSION.cwd}
                onRemove={noAnswer}
              />
            ) : null}
            {activeRecipeRef !== null ? (
              <ReferenceChipView
                refItem={activeRecipeRef}
                layout="bar"
                cwd={GALLERY_SESSION.cwd}
                onRemove={noAnswer}
              />
            ) : null}
          </div>
          <DelegationBar
            references={GALLERY_MENTION_REFERENCES}
            issues={[
              {
                referenceId: GALLERY_RECIPE_MENTION_REFERENCE?.id ?? 'recipe',
                code: 'RECIPE_WORKSPACE_SOURCE',
                severity: 'warning',
                message: 'Workspace recipe “security-audit” is repo-controlled; review its phases and body.',
              },
              {
                referenceId: GALLERY_PLUGIN_MENTION_REFERENCE?.id ?? 'plugin',
                code: 'PLUGIN_READ_ONLY_MODE',
                severity: 'warning',
                message: 'Read-only mode will reject mutating plugin tools: pause.',
              },
            ]}
            onUpdateReference={noAnswer}
            onRemoveReference={noAnswer}
          />
          <div className="grid grid-cols-1 gap-3 @[520px]/thread:grid-cols-2">
            {activePluginRef !== null ? (
              <div className="rounded-lg border border-border-subtle bg-card p-3">
                <PluginMentionConfigFields
                  reference={activePluginRef}
                  onChange={(next) => setShownPluginRef(next)}
                />
              </div>
            ) : null}
            {activeRecipeRef !== null ? (
              <div className="rounded-lg border border-border-subtle bg-card p-3">
                <RecipeMentionConfigFields reference={activeRecipeRef} />
              </div>
            ) : null}
          </div>
        </div>

        <GalleryViewportFrame>
          <div className="max-h-150 overflow-y-auto rounded-xl border border-border bg-background">
            <SettingsHostProvider
              value={{ sessionId: GALLERY_SESSION_ID, onClose: noAnswer, openSettings: noAnswer }}
            >
              <CoordinationRecipesPane />
            </SettingsHostProvider>
          </div>
        </GalleryViewportFrame>

        <GalleryViewportFrame>
          <div className="flex h-104 flex-col overflow-hidden bg-sidebar">
            <RunView run={galleryRun} sessionId={GALLERY_SESSION_ID} onOpenInbox={() => {}} />
          </div>
        </GalleryViewportFrame>

        <div className="space-y-3 rounded-xl border border-border bg-background p-3">
          <div className="text-ui-xs font-semibold text-foreground">Agents · Detached run (adopt)</div>
          <DetachedRunsNotice
            runs={[
              { rootId: 'run_gallery_1', title: 'Release audit', runningChildren: 2 },
              { rootId: 'run_gallery_2', title: 'Docs sweep', runningChildren: 1 },
            ]}
            onAdopt={noAnswer}
          />
          <DetachedRunsNotice
            runs={[{ rootId: 'run_gallery_1', title: 'Release audit', runningChildren: 0 }]}
            busyRootId="run_gallery_1"
            onAdopt={noAnswer}
          />
          <DetachedRunsNotice
            runs={[{ rootId: 'run_gallery_1', title: 'Release audit', runningChildren: 1 }]}
            error="session 'ses_other' is already part of run 'run_other'"
            onAdopt={noAnswer}
          />
        </div>

        <div className="space-y-3 rounded-xl border border-border bg-background p-3">
          <div className="text-ui-xs font-semibold text-foreground">Agents · Dock</div>
          <CrewDock
            model={crewModel}
            visible={crewVisible}
            overflow={crewOverflow}
            compact={false}
            prefs={DEFAULT_CREW_PREFERENCES}
            motion="lively"
            now={galleryNow}
            connected
            thanksId={null}
            selectedId={null}
            interactions={crewInteractions}
            onExpand={noAnswer}
            mascotTargets={crewTargets}
          />
          <div className="pt-2 text-ui-xs font-semibold text-foreground">Agents · Stage</div>
          <CrewWorld
            model={crewModel}
            visible={crewVisible}
            overflow={crewOverflow}
            prefs={{ ...DEFAULT_CREW_PREFERENCES, world: 'orbit' }}
            motion="lively"
            now={galleryNow}
            connected
            thanksId={null}
            selectedId={null}
            interactions={crewInteractions}
            onMinimize={noAnswer}
            mascotTargets={crewTargets}
          />
          {crewStory !== null ? (
            <CrewStoryStripView
              model={crewStory}
              mode="rich"
              messageId="gallery_story"
              onOpenDetails={noAnswer}
              onOpenChat={noAnswer}
            />
          ) : null}
          {needsView !== undefined ? (
            <div className="max-w-sm">
              <CrewGlanceCard
                view={needsView}
                motion="lively"
                onReply={async () => {}}
                onResponded={noAnswer}
                onOpenChat={noAnswer}
                onOpenDetails={noAnswer}
              />
            </div>
          ) : null}
        </div>
      </div>
    </GallerySection>
  );
}
