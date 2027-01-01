import { Button } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { NoAssistantsEmptyState } from '../../shell/no-assistants-empty-state.tsx';
import { AssistantModelPopover } from '../../thread/new-session/assistant-model-popover.tsx';
import { GlobeHorizonBackdrop } from '../../thread/new-session/globe-horizon-backdrop.tsx';
import { ModePill } from '../../thread/new-session/mode-pill.tsx';
import { TargetSelectors } from '../../thread/new-session/target-selectors.tsx';
import { OnboardingState } from '../../thread/onboarding-state.tsx';
import {
  GALLERY_ADAPTER_INFO,
  GALLERY_ADAPTERS,
  GALLERY_CWD,
  GALLERY_SESSIONS,
  GALLERY_WORKSPACE,
  GALLERY_WORKSPACE_ID,
  GALLERY_WORKSPACES,
} from '../gallery-fixtures.ts';
import { GallerySection } from '../gallery-primitives.tsx';
import { GalleryViewportFrame, noAnswer } from '../gallery-workspace-shared.tsx';

export function OnboardingSection() {
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [modeOpen, setModeOpen] = useState(false);

  return (
    <GallerySection
      id="workspace-onboarding"
      title="Onboarding & New Session"
      description="Folder/workspace targets, assistant/model picker, mode pill, inline resume starters and the real create-session flow."
    >
      <GalleryViewportFrame>
        <div className="space-y-3">
          <TargetSelectors
            idPrefix="gallery-target-selectors"
            branch="main"
            workspace={{
              list: [...GALLERY_WORKSPACES],
              selectedId: GALLERY_WORKSPACE_ID,
              selected: GALLERY_WORKSPACE,
              creating: false,
              newName: '',
              error: null,
              popoverOpen: false,
              onPopoverOpenChange: noAnswer,
              onChoose: noAnswer,
              onToggleCreate: noAnswer,
              onNewNameChange: noAnswer,
              onBlur: noAnswer,
              onCreateWorktree: noAnswer,
            }}
            folder={{
              choices: [GALLERY_CWD, '/workspace/dirijen/docs'],
              cwd: GALLERY_CWD,
              serverCwd: '/workspace',
              error: null,
              popoverOpen: false,
              browserOpen: false,
              loadDirs: async () => ({
                path: GALLERY_CWD,
                parent: '/workspace',
                home: '/home/user',
                entries: GALLERY_WORKSPACES.map((workspace) => ({
                  name: workspace.name,
                  path: `/workspace/${workspace.id}`,
                  isGitRepo: true,
                  isWorktree: false,
                })),
              }),
              createDir: async () => ({
                path: GALLERY_CWD,
                parent: '/workspace',
                home: '/home/user',
                entries: [],
              }),
              onPopoverOpenChange: noAnswer,
              onBrowserOpenChange: noAnswer,
              onCwdChange: noAnswer,
              onBlur: noAnswer,
            }}
          />
          <div className="relative overflow-hidden rounded-xl border border-border bg-background px-4 py-6">
            <GlobeHorizonBackdrop />
            <div className="relative z-10">
              <OnboardingState
                adapters={[...GALLERY_ADAPTERS]}
                sessions={[...GALLERY_SESSIONS]}
                workspaces={[...GALLERY_WORKSPACES]}
                serverCwd="/workspace"
                recentFolders={[GALLERY_CWD]}
                refreshing={false}
                onRefresh={noAnswer}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setAssistantOpen(true)}>
              Assistant & model
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setModeOpen(true)}>
              Permission mode
            </Button>
          </div>
          <AssistantModelPopover
            idPrefix="gallery-assistant-model"
            open={assistantOpen}
            onOpenChange={setAssistantOpen}
            adapters={[...GALLERY_ADAPTERS]}
            adapterId="alpha"
            onAdapterChange={noAnswer}
            waitingForModels={false}
            usesFreeModel={false}
            model="alpha-model-1"
            freeModel="alpha-model-3"
            modelQuery=""
            modelChoices={[]}
            onModelChange={noAnswer}
            onFreeModelChange={noAnswer}
            onModelQueryChange={noAnswer}
          />
          <ModePill
            idPrefix="gallery-mode-pill"
            open={modeOpen}
            onOpenChange={setModeOpen}
            usesFreeMode={false}
            mode="ask"
            freeMode="default"
            modes={GALLERY_ADAPTER_INFO.permissions.modes}
            onModeChange={noAnswer}
            onFreeModeChange={noAnswer}
          />
          <NoAssistantsEmptyState refreshing={false} onRefresh={noAnswer} />
        </div>
      </GalleryViewportFrame>
    </GallerySection>
  );
}
