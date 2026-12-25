import type { ShellLayout } from '@dirijen/web-sdk/client';
import { Sheet, SheetTitle } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { ReactNode, RefObject } from 'react';
import { Group, type GroupImperativeHandle, Panel } from 'react-resizable-panels';
import { ResizeHandle } from '../components/resize-handle.tsx';
import {
  DEFAULT_SIZES,
  DETAIL_MAX,
  DETAIL_MIN,
  MAIN_MIN,
  PANEL_IDS,
  SESSIONS_MAX,
  SESSIONS_MIN,
} from '../shell/shell-layout-math.ts';

export { DEFAULT_SIZES, PANEL_IDS };

export interface WorkspaceShellTemplateProps {
  readonly compact: boolean;
  readonly sessionsOpen: boolean;
  readonly detailOpen: boolean;
  readonly detailMaximized: boolean;
  readonly onSessionsOpenChange: (open: boolean) => void;
  readonly onDetailOpenChange: (open: boolean) => void;
  readonly sidebar: ReactNode;
  readonly main: ReactNode;
  readonly inspector: ReactNode;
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
 * Pure shell layout template: desktop resizable panels and compact drawer
 * sheets with slot regions. State and resize math are owned by the shell hook.
 */
export function WorkspaceShellTemplate({
  compact,
  sessionsOpen,
  detailOpen,
  detailMaximized,
  onSessionsOpenChange,
  onDetailOpenChange,
  sidebar,
  main,
  inspector,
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
  return (
    <>
      <div
        data-slot="app-shell"
        className={cn(
          'fixed inset-x-0 top-(--app-viewport-top,0px) flex h-(--app-viewport-height,100dvh) w-full flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] text-foreground',
          className,
        )}
      >
        {banner}
        {compact ? (
          <>
            <div className="min-h-0 flex-1">{main}</div>
            <Sheet
              open={sessionsOpen}
              onOpenChange={(open) => {
                if (open) onDetailOpenChange(false);
                onSessionsOpenChange(open);
              }}
              side="left"
            >
              <SheetTitle className="sr-only">Conversations</SheetTitle>
              <div className="h-full min-h-0">{sidebar}</div>
            </Sheet>
            <Sheet
              open={detailOpen}
              onOpenChange={(open) => {
                if (open) onSessionsOpenChange(false);
                onDetailOpenChange(open);
              }}
              side="right"
            >
              <SheetTitle className="sr-only">Inspector</SheetTitle>
              <div className="h-full min-h-0">{inspector}</div>
            </Sheet>
          </>
        ) : detailOpen && detailMaximized ? (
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
                  minSize={`${SESSIONS_MIN}`}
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

            <Panel id={PANEL_IDS.main} minSize={`${MAIN_MIN}`} className="min-w-0">
              {main}
            </Panel>

            {detailOpen ? (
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
                  minSize={`${DETAIL_MIN}`}
                  maxSize={`${DETAIL_MAX}`}
                  className="min-w-0"
                >
                  {inspector}
                </Panel>
              </>
            ) : null}
          </Group>
        )}
      </div>
      {overlay}
    </>
  );
}
