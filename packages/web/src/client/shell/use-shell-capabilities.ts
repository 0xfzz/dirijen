/**
 * Plugin-facing shell capabilities: inspector, session, settings, composer,
 * and split-pane actions exposed through scoped capability tokens.
 */

import { MAX_WORKSPACE_PANE_SESSIONS, type Pane, type Session } from '@dirijen/web-sdk';
import {
  ShellActionCapabilityToken,
  TextBufferCapabilityToken,
  type WireClient,
} from '@dirijen/web-sdk/client';
import { useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import type { useToast } from '@dirijen/web-sdk/ui';
import { useEffect } from 'react';
import { requestComposerMention } from '../lib/composer-mention.ts';
import { DEFAULT_SETTINGS_SECTION_ID, type SettingsSectionId } from '../lib/settings-sections.ts';
import { planOpenSessionsInSplit } from '../lib/shell-capabilities-logic.ts';
import type { InspectorTab } from '../panels/detail-panel.tsx';
import { refusalOf } from '../thread/controls/refusal.tsx';
import {
  defaultTemplateForCount,
  openWorkspacePaneState,
  type PaneLayoutState,
  paneNameFromSessions,
} from '../thread/panes.ts';

export interface ShellCapabilityDeps {
  readonly client: WireClient;
  readonly toast: ReturnType<typeof useToast>;
  readonly sessionById: ReadonlyMap<string, Session>;
  readonly commitPaneState: (next: PaneLayoutState, pushHistory?: boolean) => void;
  readonly upsertPane: (pane: Pane) => void;
  readonly handleOpenInPane: (sessionId: string) => void;
  readonly onSelect: (sessionId: string | null) => void;
  readonly openDetailDrawer: (tab: InspectorTab) => void;
  readonly inspectorStateRef: { current: { open: boolean; tab: InspectorTab } };
  readonly openSettingsSection: (section?: SettingsSectionId) => void;
}

export function useShellCapabilities({
  client,
  toast,
  sessionById,
  commitPaneState,
  upsertPane,
  handleOpenInPane,
  onSelect,
  openDetailDrawer,
  inspectorStateRef,
  openSettingsSection,
}: ShellCapabilityDeps): void {
  const runtime = useClientRuntime();
  useEffect(() => {
    const openSessionsInSplit = (sessionIds: readonly string[]): void => {
      const plan = planOpenSessionsInSplit(sessionIds, new Set(sessionById.keys()));
      if (plan.kind === 'none') return;
      if (plan.kind === 'single') {
        handleOpenInPane(plan.sessionId);
        return;
      }
      if (plan.limited) {
        toast.push(`Opening the first ${MAX_WORKSPACE_PANE_SESSIONS} sessions in split panes.`, 'info');
      }
      const limited = plan.sessionIds;
      const members = limited
        .map((id) => sessionById.get(id))
        .filter((entry): entry is Session => entry !== undefined);
      void client
        .createPane({
          name: paneNameFromSessions(members),
          sessionIds: limited,
          settings: {
            template: defaultTemplateForCount(limited.length),
            slots: limited,
          },
        })
        .then((created) => {
          upsertPane(created);
          commitPaneState(openWorkspacePaneState(created, new Set(sessionById.keys()), limited[0]));
        })
        .catch((error: unknown) => {
          toast.push(refusalOf(error).message, 'destructive');
        });
    };
    return runtime.scopes.provide(
      ShellActionCapabilityToken,
      {},
      {
        openInspectorPanel: (panelId) => {
          inspectorStateRef.current = { open: true, tab: panelId as InspectorTab };
          openDetailDrawer(panelId as InspectorTab);
        },
        openSessions: (sessionIds) => {
          const first = sessionIds[0];
          if (first !== undefined) onSelect(first);
        },
        openSessionsInSplit,
        openSettingsSection: (section) => {
          openSettingsSection(section === '' ? DEFAULT_SETTINGS_SECTION_ID : (section as SettingsSectionId));
        },
        focusComposer: () => {
          runtime.scopes.resolve(TextBufferCapabilityToken)?.focus();
        },
        insertComposerMention: (kind, payload) => {
          requestComposerMention(kind, payload);
        },
      },
    );
  }, [
    client,
    commitPaneState,
    handleOpenInPane,
    inspectorStateRef,
    onSelect,
    openDetailDrawer,
    openSettingsSection,
    sessionById,
    runtime,
    toast,
    upsertPane,
  ]);
}
