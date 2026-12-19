import { Badge, Button, TabsTrigger } from '@dirijen/web-sdk/ui';
import { useRef, useState } from 'react';
import type { GroupImperativeHandle } from 'react-resizable-panels';
import {
  InspectorPanelTemplate,
  ManagerPageTemplate,
  SettingsPaneTemplate,
  StandalonePageTemplate,
  WorkspaceShellTemplate,
} from '../templates/index.ts';
import { GalleryEmptyState, GallerySection } from './gallery-primitives.tsx';

function ShellTemplatePreview() {
  const groupRef = useRef<GroupImperativeHandle | null>(null);
  return (
    <div className="h-56 overflow-hidden rounded-lg border border-border">
      <WorkspaceShellTemplate
        className="relative inset-auto h-full"
        compact={false}
        sessionsOpen={false}
        detailOpen={false}
        detailMaximized={false}
        onSessionsOpenChange={() => {}}
        onDetailOpenChange={() => {}}
        sidebar={<PlaceholderSlot label="Sidebar slot" />}
        main={<PlaceholderSlot label="Main slot" />}
        inspector={<PlaceholderSlot label="Inspector slot" />}
        banner={<PlaceholderSlot label="Banner slot" />}
        overlay={null}
        layout={null}
        defaultLayout={{ main: 100 }}
        groupRef={groupRef}
        onLayoutChanged={() => {}}
        onResetSessions={() => {}}
        onKeyboardSessionsStep={() => true}
        onResetDetail={() => {}}
        onKeyboardDetailStep={() => true}
      />
    </div>
  );
}

export const TEMPLATES_KEYWORDS =
  'templates standalone manager settings pane inspector page chrome layout slots';

/** Neutral placeholder slot used by template examples in the gallery. */
function PlaceholderSlot({ label }: { label: string }) {
  return (
    <div className="rounded-md border border-dashed border-border bg-surface-subtle px-3 py-2 text-ui-xs text-muted-foreground">
      {label}
    </div>
  );
}

function InspectorTemplatePreview() {
  const [tab, setTab] = useState('sections');
  return (
    <div className="h-56 overflow-hidden rounded-lg border border-border">
      <InspectorPanelTemplate
        activeTab={tab}
        onSelectTab={setTab}
        tabs={
          <>
            <TabsTrigger value="sections">Sections</TabsTrigger>
            <TabsTrigger value="details">Details</TabsTrigger>
          </>
        }
        actions={
          <Badge variant="outline" size="sm">
            Actions slot
          </Badge>
        }
      >
        <div className="p-3 text-ui-xs text-muted-foreground">
          Inspector body slot · active tab: <span className="font-mono">{tab}</span>
        </div>
      </InspectorPanelTemplate>
    </div>
  );
}

export function TemplatesShowcase({
  matches,
  query = '',
  onClearFilter,
  hideEmpty = false,
}: {
  matches: (text: string) => boolean;
  query?: string | undefined;
  onClearFilter?: (() => void) | undefined;
  hideEmpty?: boolean | undefined;
}) {
  if (!matches(TEMPLATES_KEYWORDS)) {
    return hideEmpty ? null : <GalleryEmptyState query={query} onClear={onClearFilter} />;
  }

  return (
    <GallerySection
      id="templates"
      title="Templates"
      description="Pure slot-based page and panel skeletons. Each renders with neutral placeholders and no app providers or live stores."
    >
      <div className="space-y-2">
        <div className="text-ui-xs font-medium text-muted-foreground">StandalonePageTemplate</div>
        <div className="h-56 overflow-auto rounded-lg border border-border">
          <StandalonePageTemplate
            className="min-h-0"
            title="Standalone page"
            description="Icon, title, back action, and actions slots."
            icon={
              <Badge variant="outline" size="sm">
                Icon
              </Badge>
            }
            onBack={() => {}}
            backLabel="Back"
            actions={
              <Button type="button" size="xs" variant="outline">
                Action
              </Button>
            }
          >
            <PlaceholderSlot label="Page content slot" />
          </StandalonePageTemplate>
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-ui-xs font-medium text-muted-foreground">ManagerPageTemplate</div>
        <ManagerPageTemplate
          heading="Sample manager"
          description="Actions, banners, install panel, toolbar, empty state, list, and below slots."
          actions={
            <Button type="button" size="sm" variant="outline">
              Manage
            </Button>
          }
          banners={<PlaceholderSlot label="Banners slot" />}
          installPanel={<PlaceholderSlot label="Install panel slot" />}
          toolbar={<PlaceholderSlot label="Toolbar slot" />}
          emptyState={null}
          below={<PlaceholderSlot label="Below slot" />}
        >
          <PlaceholderSlot label="Manager list slot" />
        </ManagerPageTemplate>
      </div>

      <div className="space-y-2">
        <div className="text-ui-xs font-medium text-muted-foreground">SettingsPaneTemplate</div>
        <div className="rounded-lg border border-border p-4">
          <SettingsPaneTemplate
            title="Sample settings pane"
            description="Pane heading rhythm with an action slot and neutral content slot."
            action={
              <Button type="button" size="xs" variant="ghost">
                Action
              </Button>
            }
          >
            <PlaceholderSlot label="Settings content slot" />
          </SettingsPaneTemplate>
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-ui-xs font-medium text-muted-foreground">InspectorPanelTemplate</div>
        <InspectorTemplatePreview />
      </div>

      <div className="space-y-2">
        <div className="text-ui-xs font-medium text-muted-foreground">WorkspaceShellTemplate</div>
        <ShellTemplatePreview />
      </div>
    </GallerySection>
  );
}
