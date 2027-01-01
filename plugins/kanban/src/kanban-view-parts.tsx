import { Button, ChoiceChipGroup, EmptyState, Skeleton } from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, WarningCircle } from '@phosphor-icons/react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { KanbanCardPreview } from './kanban-card.tsx';
import type { KanbanColumnSummary } from './shared.ts';
import type { useKanbanDnd } from './use-kanban-dnd.ts';

type KanbanDnd = ReturnType<typeof useKanbanDnd>;

export function MobileColumnTabs({
  columns,
  totalTasks,
  selectedId,
  onSelect,
}: {
  readonly columns: readonly KanbanColumnSummary[];
  readonly totalTasks: number;
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}) {
  // Panel filter: "All" plus one chip per column that holds tasks; visible at every panel width.
  const populated = columns.filter((col) => col.taskCount > 0);
  if (populated.length <= 1) return null;
  const items = [
    { id: 'all', label: `All ${totalTasks}` },
    ...populated.map((col) => ({ id: col.id, label: `${col.title} ${col.taskCount}` })),
  ];
  return (
    <div className="flex shrink-0 overflow-x-auto px-3 pt-2 pb-1 scrollbar-none">
      <ChoiceChipGroup
        aria-label="Filter columns"
        items={items}
        selectedId={selectedId}
        onSelect={onSelect}
        density="compact"
        tone="neutral"
        className="w-auto flex-nowrap"
      />
    </div>
  );
}

export function BoardSkeleton({ isListMode }: { readonly isListMode: boolean }) {
  if (isListMode) {
    return (
      <div className="flex min-h-0 flex-1 flex-col p-3">
        <div className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-background p-3">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex items-center gap-2.5">
              <Skeleton className="size-6 shrink-0 rounded-md" />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Skeleton className="h-2.5 w-full rounded-full" />
                <Skeleton className="h-2.5 w-3/5 rounded-full" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 gap-3 overflow-hidden p-3">
      <Skeleton className="h-72 w-64 shrink-0 rounded-xl" />
      <Skeleton className="h-56 w-64 shrink-0 rounded-xl" />
      <Skeleton className="h-64 w-64 shrink-0 rounded-xl" />
    </div>
  );
}

export function PanelLoadError({
  message,
  busy,
  onRetry,
}: {
  readonly message: string;
  readonly busy: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col p-3">
      <EmptyState
        variant="sheet"
        size="compact"
        icon={<WarningCircle size={20} aria-hidden="true" />}
        title="Could not load tasks"
        hint={message === '' ? 'Retry to load the task board.' : message}
        action={
          <Button type="button" variant="outline" size="xs" disabled={busy} onClick={onRetry}>
            <ArrowsClockwise size={13} aria-hidden="true" />
            Retry
          </Button>
        }
      />
    </div>
  );
}

export function DragOverlay({ dnd, compact }: { readonly dnd: KanbanDnd; readonly compact: boolean }) {
  if (dnd.activeDrag === null || typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="kanban-drag-overlay"
      style={
        {
          '--kanban-drag-w': `${Math.round(dnd.activeDrag.width)}px`,
          '--kanban-drag-x': `${Math.round(dnd.activeDrag.x)}px`,
          '--kanban-drag-y': `${Math.round(dnd.activeDrag.y)}px`,
        } as CSSProperties
      }
    >
      <KanbanCardPreview task={dnd.activeDrag.task} compact={compact} />
    </div>,
    document.body,
  );
}

export function RestoreBanner({
  count,
  busy,
  onRestore,
}: {
  readonly count: number;
  readonly busy: boolean;
  readonly onRestore: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle px-3 py-1.5">
      <span className="type-caption text-muted-foreground">
        {count === 1 ? '1 default column is missing.' : `${count} default columns are missing.`}
      </span>
      <Button type="button" variant="outline" size="xs" disabled={busy} onClick={onRestore}>
        Restore columns
      </Button>
    </div>
  );
}
