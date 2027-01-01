import {
  Badge,
  Button,
  MediaFrame,
  MediaStage,
  TabsTrigger,
  WorkbenchAlert,
  WorkbenchMetaBar,
  WorkbenchToolbar,
} from '@dirijen/web-sdk/ui';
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
        sidebarOverlay={false}
        inspectorOverlay={false}
        inspectorSide="right"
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
  'templates standalone manager settings pane inspector page chrome layout slots workbench toolbar meta stage media frame alert plugin overlay';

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
          Inspector body slot · active tab: <span className="type-identifier">{tab}</span>
        </div>
      </InspectorPanelTemplate>
    </div>
  );
}

function WorkbenchToolbarPreview() {
  const toolbar = (
    <WorkbenchToolbar
      ariaLabel="Gallery workbench toolbar"
      leading={
        <Button type="button" variant="ghost" size="icon-sm" aria-label="History back">
          <span aria-hidden="true">←</span>
        </Button>
      }
      primary={
        <div className="truncate rounded-md border border-border bg-background px-2 py-1 text-ui-xs text-muted-foreground">
          http://localhost:5173
        </div>
      }
      actions={
        <Button type="button" size="xs">
          Open
        </Button>
      }
    />
  );
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="h-72 overflow-hidden rounded-lg border border-border">
        <StandalonePageTemplate
          layout="workbench"
          className="h-full min-h-0"
          slot="gallery-workbench"
          title="Workbench page"
          description="Full viewport-height plugin shell."
          icon={
            <Badge variant="outline" size="sm">
              Icon
            </Badge>
          }
          onBack={() => {}}
          meta={
            <Badge variant="success-subtle" size="sm">
              Running
            </Badge>
          }
          mainId="gallery-workbench-main"
          toolbar={toolbar}
        >
          <WorkbenchMetaBar leading="Gallery page · localhost" trailing="1280×800" />
          <MediaStage hint="Click to interact">
            <MediaFrame>
              <div className="h-24 w-40 bg-muted" />
            </MediaFrame>
          </MediaStage>
        </StandalonePageTemplate>
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-sidebar p-3">
        <div className="text-ui-xs font-medium text-muted-foreground">
          WorkbenchToolbar — stacked narrow layout inside a constrained container
        </div>
        <div className="max-w-xs overflow-hidden rounded-lg border border-border bg-background">
          {toolbar}
        </div>
        <div className="text-ui-xs font-medium text-muted-foreground">WorkbenchAlert</div>
        <WorkbenchAlert
          message="Could not reach the remote workbench."
          action={
            <Button type="button" variant="outline" size="xs">
              Retry
            </Button>
          }
        />
        <div className="text-ui-xs font-medium text-muted-foreground">MediaStage / MediaFrame</div>
        <div className="flex h-36 overflow-hidden rounded-lg border border-border">
          <MediaStage>
            <MediaFrame>
              <div className="h-16 w-24 bg-muted" />
            </MediaFrame>
          </MediaStage>
        </div>
      </div>
    </div>
  );
}

const previewNoop = (): undefined => undefined;

function InlineWorkbenchPreview() {
  const [sideOpen, setSideOpen] = useState(true);
  return (
    <div className="h-72 overflow-hidden rounded-lg border border-border">
      <StandalonePageTemplate
        layout="workbench"
        headerMode="inline"
        className="h-full min-h-0"
        slot="gallery-inline-workbench"
        title="Inline workbench page"
        onBack={previewNoop}
        backLabel="Back"
        mainId="gallery-inline-workbench-main"
        headerContent={
          <div className="flex h-8 min-w-0 flex-1 items-center rounded-lg border border-border-subtle bg-surface-subtle px-2.5 type-caption text-muted-foreground">
            <span className="truncate">http://localhost:5173</span>
          </div>
        }
        actions={
          <Button type="button" size="sm" className="h-8 shrink-0">
            Action
          </Button>
        }
        alert={<WorkbenchAlert message={null} />}
        sidePanelTitle="Details & logs"
        sidePanelLabel="Workbench details"
        sidePanelOpen={sideOpen}
        onSidePanelOpenChange={setSideOpen}
        sidePanel={
          <div className="flex flex-col gap-3 p-4">
            <div className="type-caption text-muted-foreground">
              Collapsible drawer managed by StandalonePageTemplate. Overlays cleanly on containers below 640
              px.
            </div>
            <PlaceholderSlot label="Side panel content slot" />
          </div>
        }
      >
        <MediaStage hint="Inline 52 px header + collapsible side panel">
          <MediaFrame>
            <div className="h-24 w-40 bg-muted" />
          </MediaFrame>
        </MediaStage>
      </StandalonePageTemplate>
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
        <div className="text-ui-xs font-medium text-muted-foreground">Plugin Workbench</div>
        <WorkbenchToolbarPreview />
      </div>

      <div className="space-y-2">
        <div className="type-caption font-medium text-muted-foreground">
          Plugin Workbench — Inline studio header &amp; side panel
        </div>
        <InlineWorkbenchPreview />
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
