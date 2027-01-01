/** Every Settings pane as the dialog hosts it, each in its own bounded frame. */
import type { ReactNode } from 'react';
import { HarnessesManagerContent } from '../../harnesses/harnesses-manager-page.tsx';
import { PluginsSettingsPane } from '../../plugins/settings-plugins-pane.tsx';
import { CoordinationCatalogPane } from '../../settings/coordination-catalog-pane.tsx';
import { SettingsHostProvider } from '../../settings/settings-host.tsx';
import {
  AppearanceSettingsPane,
  GeneralSettingsPane,
  PolicySettingsPane,
  RecallSettingsPane,
  ShortcutsSettingsPane,
} from '../../settings/settings-panes.tsx';
import { GALLERY_SESSION_ID } from '../gallery-fixtures.ts';
import { GallerySection } from '../gallery-primitives.tsx';
import { noAnswer } from '../gallery-workspace-shared.tsx';

function PaneFrame({ children }: { readonly children: ReactNode }) {
  return (
    <div className="h-96 min-w-0 overflow-y-auto rounded-xl border border-border bg-card p-4">{children}</div>
  );
}

const HOST = { sessionId: GALLERY_SESSION_ID, onClose: noAnswer, openSettings: noAnswer };

export function SettingsPanesSection() {
  return (
    <GallerySection
      id="workspace-settings"
      title="Settings panes"
      description="General, Appearance, Harnesses, Agent Catalog, Policy, Recall, Plugins and Shortcuts against the mock client."
    >
      <SettingsHostProvider value={HOST}>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <PaneFrame>
            <GeneralSettingsPane />
          </PaneFrame>
          <PaneFrame>
            <AppearanceSettingsPane />
          </PaneFrame>
          <PaneFrame>
            <HarnessesManagerContent embedded />
          </PaneFrame>
          <PaneFrame>
            <CoordinationCatalogPane />
          </PaneFrame>
          <PaneFrame>
            <PolicySettingsPane />
          </PaneFrame>
          <PaneFrame>
            <RecallSettingsPane />
          </PaneFrame>
          <PaneFrame>
            <PluginsSettingsPane />
          </PaneFrame>
          <PaneFrame>
            <ShortcutsSettingsPane />
          </PaneFrame>
        </div>
      </SettingsHostProvider>
    </GallerySection>
  );
}
