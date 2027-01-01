import type { ShellLayout } from '@dirijen/web-sdk/client';
import { Sheet, SheetTitle } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { Group, type GroupImperativeHandle, Panel } from 'react-resizable-panels';
import { ResizeHandle } from '../components/resize-handle.tsx';
import {
  DEFAULT_SIZES,
  DETAIL_MAX,
  PANEL_IDS,
  SESSIONS_MAX,
  SHELL_MIN_SIZES_PX,
} from '../shell/shell-layout-math.ts';

export { DEFAULT_SIZES, PANEL_IDS };

/** Design screen height the compact inspector heights were drawn against. */
const DESIGN_SCREEN_HEIGHT_PX = 844;
/** Compact inspector sheet heights by panel, in design px; unlisted panels use the default. */
const INSPECTOR_SHEET_HEIGHT_PX: Readonly<Record<string, number>> = { files: 660, git: 624, agents: 597 };
const DEFAULT_INSPECTOR_SHEET_HEIGHT_PX = 796;

/** Class that reads the sheet height from `--inspector-sheet-height`, set by `inspectorSheetHeight`. */
const INSPECTOR_SHEET_HEIGHT_CLASS = 'h-(--inspector-sheet-height) max-h-(--inspector-sheet-height)';
/** Details sheet hugs its content up to the safe viewport cap; min-h prevents a jump while lazy details load. */
const INSPECTOR_SHEET_CONTENT_CLASS = 'h-auto min-h-72 max-h-(--inspector-sheet-height)';

/** Viewport-share height for the compact inspector sheet, clamped under the top safe area. */
export function inspectorSheetHeight(panelId: string | undefined): string {
  const px =
    (panelId === undefined ? undefined : INSPECTOR_SHEET_HEIGHT_PX[panelId]) ??
    DEFAULT_INSPECTOR_SHEET_HEIGHT_PX;
  return `min(${(px / DESIGN_SCREEN_HEIGHT_PX) * 100}dvh, calc(100dvh - 48px))`;
}

export interface WorkspaceShellTemplateProps {
  readonly sidebarOverlay: boolean;
  readonly inspectorOverlay: boolean;
  /** Edge an overlaid inspector enters from. */
  readonly inspectorSide: 'bottom' | 'right';
  readonly sessionsOpen: boolean;
  readonly detailOpen: boolean;
  readonly detailMaximized: boolean;
  readonly onSessionsOpenChange: (open: boolean) => void;
  readonly onDetailOpenChange: (open: boolean) => void;
  readonly sidebar: ReactNode;
  readonly main: ReactNode;
  readonly inspector: ReactNode;
  /** Active inspector panel; sets the compact sheet height. */
  readonly inspectorPanelId?: string | undefined;
  readonly banner?: ReactNode;
  readonly overlay?: ReactNode;
  readonly layout?: ShellLayout | null;
  readonly defaultLayout: ShellLayout;
  readonly groupRef: RefObject<GroupImperativeHandle | null>;
  readonly onLayoutChanged: (next: ShellLayout) => void;
  readonly onResetSessions: () => void;
  readonly onKeyboardSessionsStep: (deltaPct: number) => boolean;
  readonly onResetDetail: () => void;
  readonly onKeyboardDetailStep: (deltaPct: number) => boolean;
  readonly className?: string;
}

/**
 * Pure shell layout template: docked resizable panels and overlay drawer sheets
 * with slot regions. State and resize math are owned by the shell hook.
 */
export function WorkspaceShellTemplate({
  sidebarOverlay,
  inspectorOverlay,
  inspectorSide,
  sessionsOpen,
  detailOpen,
  detailMaximized,
  onSessionsOpenChange,
  onDetailOpenChange,
  sidebar,
  main,
  inspector,
  inspectorPanelId,
  banner,
  overlay,
  layout,
  defaultLayout,
  groupRef,
  onLayoutChanged,
  onResetSessions,
  onKeyboardSessionsStep,
  onResetDetail,
  onKeyboardDetailStep,
  className,
}: WorkspaceShellTemplateProps) {
  const detailDocked = !inspectorOverlay && detailOpen;

  const sidebarSheet = sidebarOverlay ? (
    <Sheet
      open={sessionsOpen}
      onOpenChange={(open) => {
        if (open) onDetailOpenChange(false);
        onSessionsOpenChange(open);
      }}
      side="left"
      width="sidebar"
    >
      <SheetTitle className="sr-only">Conversations</SheetTitle>
      <div className="h-full min-h-0">{sidebar}</div>
    </Sheet>
  ) : null;

  const inspectorSheet = inspectorOverlay ? (
    <Sheet
      open={detailOpen}
      onOpenChange={(open) => {
        if (open && sidebarOverlay) onSessionsOpenChange(false);
        onDetailOpenChange(open);
      }}
      side={inspectorSide}
      {...(inspectorSide === 'bottom'
        ? {
            size: 'content' as const,
            className:
              inspectorPanelId === 'overview' ? INSPECTOR_SHEET_CONTENT_CLASS : INSPECTOR_SHEET_HEIGHT_CLASS,
            style: { '--inspector-sheet-height': inspectorSheetHeight(inspectorPanelId) } as CSSProperties,
          }
        : { width: 'inspector' as const })}
    >
      <SheetTitle className="sr-only">Inspector</SheetTitle>
      <div className="flex min-h-0 flex-auto flex-col">{inspector}</div>
    </Sheet>
  ) : null;

  const columns =
    detailDocked && detailMaximized ? (
      <>
        <div className="hidden">{main}</div>
        <div className="min-h-0 flex-1">{inspector}</div>
      </>
    ) : (
      <Group
        groupRef={groupRef}
        id="dirijen-shell"
        orientation="horizontal"
        className="min-h-0 flex-1"
        defaultLayout={defaultLayout}
        onLayoutChanged={(next, meta) => {
          if (meta.isUserInteraction) onLayoutChanged(meta.requestedLayout ?? next);
        }}
      >
        {sessionsOpen ? (
          <>
            <Panel
              id={PANEL_IDS.sessions}
              defaultSize={`${DEFAULT_SIZES.sessions}`}
              minSize={SHELL_MIN_SIZES_PX.sessions}
              maxSize={`${SESSIONS_MAX}`}
              className="min-w-0"
            >
              {sidebar}
            </Panel>
            <ResizeHandle
              ariaLabel="Resize sessions sidebar"
              hasCustomSizes={layout?.[PANEL_IDS.sessions] !== undefined}
              onResetSizes={onResetSessions}
              onKeyboardStep={onKeyboardSessionsStep}
            />
          </>
        ) : null}

        <Panel id={PANEL_IDS.main} minSize={SHELL_MIN_SIZES_PX.main} className="min-w-0">
          {main}
        </Panel>

        {detailDocked ? (
          <>
            <ResizeHandle
              ariaLabel="Resize inspector panel"
              hasCustomSizes={layout?.[PANEL_IDS.detail] !== undefined}
              onResetSizes={onResetDetail}
              onKeyboardStep={onKeyboardDetailStep}
            />
            <Panel
              id={PANEL_IDS.detail}
              defaultSize={`${DEFAULT_SIZES.detail}`}
              minSize={SHELL_MIN_SIZES_PX.detail}
              maxSize={`${DETAIL_MAX}`}
              className="min-w-0"
            >
              {inspector}
            </Panel>
          </>
        ) : null}
      </Group>
    );

  return (
    <>
      <div
        data-slot="app-shell"
        className={cn(
          'fixed inset-x-0 top-(--app-viewport-top,0px) flex h-(--app-viewport-height,100dvh) w-full flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-foreground',
          className,
        )}
      >
        {banner}
        {sidebarOverlay ? <div className="min-h-0 flex-1">{main}</div> : columns}
        {sidebarSheet}
        {inspectorSheet}
      </div>
      {overlay}
    </>
  );
}
