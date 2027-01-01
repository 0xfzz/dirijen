/**
 * Run roster: one 32px row per agent (harness glyph, name, status), matching
 * the Agents panel body. The origin session is the viewer, not a roster row;
 * its direct children sit at the top level. Keyboard tree navigation and
 * collapse of sub-trees are kept for nested runs.
 */

import type { CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import { Button, defineSurface, IconButton, StatusDot } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CaretDown,
  CaretRight,
  ChatCircle,
  CheckCircle,
  CircleNotch,
  Columns,
  GitBranch,
  WarningCircle,
} from '@phosphor-icons/react';
import { useMemo, useRef, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import {
  clearParticipantHover,
  setParticipantHover,
  useParticipantHover,
} from '../lib/participant-hover-store.ts';
import { AgentIcon } from './agent-icon.tsx';
import { type RosterStatusIcon, rosterStatus } from './roster/roster-status.ts';
import { selectChildrenByParent, selectPendingCountByAddress, toneClass } from './selectors.ts';

export interface ParticipantTreeProps {
  readonly participants: readonly CoordParticipantDto[];
  readonly messages: readonly CoordMessageDto[];
  readonly selfParticipant?: CoordParticipantDto | null | undefined;
  readonly selectedId: string | null;
  readonly onSelect: (participantId: string) => void;
  readonly onOpenSession?: ((sessionId: string) => void) | undefined;
  readonly onOpenSplit?: ((sessionId: string) => void) | undefined;
}

interface FlatNode {
  readonly participant: CoordParticipantDto;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly queuePosition?: number | undefined;
  readonly pendingAsks: number;
}

const STATUS_ICON: Record<RosterStatusIcon, typeof CircleNotch | null> = {
  spin: CircleNotch,
  warning: WarningCircle,
  check: CheckCircle,
  none: null,
};

/** Flattens the roster in tree order, dropping the viewer's own root row. */
export function flattenRoster(
  participants: readonly CoordParticipantDto[],
  selfId: string | undefined,
  collapsed: ReadonlySet<string>,
  pendingByAddress: ReadonlyMap<string, number>,
  queuePositions: ReadonlyMap<string, number>,
): FlatNode[] {
  const ids = new Set(participants.map((participant) => participant.id));
  const childrenByParent = selectChildrenByParent(participants);
  // Anchor at the real run root; a child session being viewed must stay in
  // its parent's subtree instead of being hoisted to depth 0.
  const root =
    participants.find((participant) => participant.parentId === null && participant.role === 'coordinator') ??
    participants.find((participant) => participant.parentId === null) ??
    null;
  const hideRoot = root !== null && root.id === selfId;
  const topLevel: CoordParticipantDto[] = [];
  if (hideRoot && root !== null) topLevel.push(...(childrenByParent.get(root.id) ?? []));
  else if (root !== null) topLevel.push(root);
  for (const participant of participants) {
    if (participant.id === root?.id) continue;
    if (participant.parentId === null || !ids.has(participant.parentId)) topLevel.push(participant);
  }
  const flat: FlatNode[] = [];
  const visited = new Set<string>();
  const visit = (participant: CoordParticipantDto, depth: number): void => {
    if (visited.has(participant.id) || participant.id === selfId) return;
    visited.add(participant.id);
    const children = (childrenByParent.get(participant.id) ?? []).filter(
      (child) => child.id !== participant.id,
    );
    flat.push({
      participant,
      depth,
      hasChildren: children.length > 0,
      queuePosition: queuePositions.get(participant.id),
      pendingAsks: pendingByAddress.get(participant.address) ?? 0,
    });
    if (!collapsed.has(participant.id)) {
      for (const child of children) visit(child, depth + 1);
    }
  };
  for (const node of topLevel) visit(node, 0);
  return flat;
}

export const ParticipantTree = defineSurface('agents.tree', ParticipantTreeView);

function ParticipantTreeView({
  participants,
  messages,
  selfParticipant,
  selectedId,
  onSelect,
  onOpenSession,
  onOpenSplit,
}: ParticipantTreeProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const hover = useParticipantHover();
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());

  const stateById = useMemo(
    () => new Map(participants.map((participant) => [participant.id, participant.state])),
    [participants],
  );

  const pendingByAddress = useMemo(() => selectPendingCountByAddress(messages), [messages]);

  const queuePositions = useMemo(() => {
    const map = new Map<string, number>();
    participants
      .filter((participant) => participant.state === 'queued')
      .sort((a, b) => a.createdAt - b.createdAt)
      .forEach((participant, index) => {
        map.set(participant.id, index + 1);
      });
    return map;
  }, [participants]);

  const nodes = useMemo(
    () => flattenRoster(participants, selfParticipant?.id, collapsed, pendingByAddress, queuePositions),
    [collapsed, participants, pendingByAddress, queuePositions, selfParticipant?.id],
  );

  const toggleCollapsed = (id: string): void => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const focusNode = (id: string): void => {
    const element = rowRefs.current.get(id);
    if (element !== undefined) element.focus();
  };

  const selectAt = (index: number): void => {
    const node = nodes[index];
    if (node === undefined) return;
    onSelect(node.participant.id);
    focusNode(node.participant.id);
  };

  const selectedIndex = nodes.findIndex((node) => node.participant.id === selectedId);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (nodes.length === 0) return;
    const index = Math.max(selectedIndex, 0);
    const current = nodes[index];
    if (current === undefined) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      selectAt(Math.min(nodes.length - 1, index + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      selectAt(Math.max(0, index - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectAt(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      selectAt(nodes.length - 1);
    } else if (event.key === 'ArrowRight') {
      if (current.hasChildren && collapsed.has(current.participant.id)) {
        event.preventDefault();
        toggleCollapsed(current.participant.id);
      } else if (current.hasChildren && !collapsed.has(current.participant.id)) {
        event.preventDefault();
        const next = nodes[index + 1];
        if (next !== undefined && next.depth > current.depth) selectAt(index + 1);
      }
    } else if (event.key === 'ArrowLeft') {
      if (current.hasChildren && !collapsed.has(current.participant.id)) {
        event.preventDefault();
        toggleCollapsed(current.participant.id);
      } else if (current.depth > 0) {
        event.preventDefault();
        for (let i = index - 1; i >= 0; i -= 1) {
          const candidate = nodes[i];
          if (candidate !== undefined && candidate.depth < current.depth) {
            selectAt(i);
            break;
          }
        }
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onSelect(current.participant.id);
    }
  };

  return (
    <div
      role="tree"
      aria-label="Run agents"
      data-ui="coordination-participant-tree"
      onKeyDown={handleKeyDown}
      className="flex flex-col gap-4"
    >
      {nodes.map((node) => {
        const participant = node.participant;
        const label = participant.name?.trim() || participant.role;
        const selected = participant.id === selectedId;
        const unmetDependencies =
          participant.state === 'queued' && participant.dependsOn !== undefined
            ? participant.dependsOn.filter((depId) => {
                const st = stateById.get(depId);
                return st !== 'completed' && st !== 'failed' && st !== 'cancelled';
              }).length
            : 0;
        const status = rosterStatus(participant, {
          needsYou: node.pendingAsks > 0,
          queuePosition: node.queuePosition,
          unmetDependencies,
        });
        const StatusIcon = STATUS_ICON[status.icon];
        // Bold marks who owes a reply; selection is shown by the detail pane, not the row.
        const emphasised = status.needsYou;
        const row = (
          <div
            className={cn(
              'group/tree-row relative flex items-center gap-0.5 rounded-lg transition-colors',
              'hover:bg-sidebar-accent/50',
              hover?.id === participant.id && hover.source !== 'sidebar'
                ? 'bg-sidebar-accent/50 ring-1 ring-brand/40 ring-inset'
                : '',
              node.depth > 0 ? 'pl-(--tree-indent)' : '',
            )}
            data-hovered={hover?.id === participant.id ? 'true' : undefined}
            onPointerEnter={() => setParticipantHover(participant.id, 'sidebar')}
            onPointerLeave={() => clearParticipantHover(participant.id)}
            onFocusCapture={() => setParticipantHover(participant.id, 'sidebar')}
            onBlurCapture={(event) => {
              const next = event.relatedTarget as Node | null;
              if (next !== null && event.currentTarget.contains(next)) return;
              clearParticipantHover(participant.id);
            }}
            style={
              node.depth > 0
                ? ({ '--tree-indent': `${node.depth * 16}px` } as React.CSSProperties)
                : undefined
            }
          >
            {node.depth > 0
              ? Array.from({ length: node.depth }, (_, level) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: fixed-depth tree guide rails
                    key={level}
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 bottom-0 left-(--guide-x) w-px bg-border/50"
                    style={{ '--guide-x': `${level * 16 + 8}px` } as React.CSSProperties}
                  />
                ))
              : null}
            {node.hasChildren ? (
              <IconButton
                type="button"
                variant="ghost"
                size="icon-sm"
                tabIndex={-1}
                label={collapsed.has(participant.id) ? `Expand ${label}` : `Collapse ${label}`}
                onClick={() => toggleCollapsed(participant.id)}
                className="size-5 shrink-0 p-0 text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent touch-or-compact:size-9"
              >
                {collapsed.has(participant.id) ? (
                  <CaretRight size={10} aria-hidden="true" />
                ) : (
                  <CaretDown size={10} aria-hidden="true" />
                )}
              </IconButton>
            ) : node.depth > 0 ? (
              <span className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <Button
              ref={(element) => {
                if (element !== null) rowRefs.current.set(participant.id, element);
                else rowRefs.current.delete(participant.id);
              }}
              type="button"
              role="treeitem"
              aria-level={node.depth + 1}
              aria-selected={selected}
              aria-expanded={node.hasChildren ? !collapsed.has(participant.id) : undefined}
              variant="ghost"
              size="xs"
              tabIndex={selected || (selectedIndex < 0 && node === nodes[0]) ? 0 : -1}
              data-participant-id={participant.id}
              data-state={participant.state}
              onClick={() => onSelect(participant.id)}
              onDoubleClick={() => {
                if (participant.sessionId !== null) onOpenSession?.(participant.sessionId);
              }}
              className="h-8 min-h-8 min-w-0 flex-1 justify-start gap-2 rounded-lg bg-transparent px-3 py-0 text-left font-normal hover:bg-transparent aria-[expanded=true]:bg-transparent active:bg-transparent touch-or-compact:min-h-11"
              data-selected={selected ? 'true' : undefined}
            >
              <AgentIcon adapterId={participant.adapterId} size={24} />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate text-ui-xs',
                  emphasised ? 'font-semibold text-foreground' : 'text-muted-foreground',
                )}
              >
                {label}
              </span>
              {participant.workspace !== undefined ? (
                <GitBranch
                  size={11}
                  className="shrink-0 text-muted-foreground"
                  aria-label="Isolated worktree"
                />
              ) : null}
              <span
                className={cn('inline-flex shrink-0 items-center gap-1.5 text-ui-xs', toneClass(status.tone))}
                data-ui="coordination-roster-status"
              >
                {StatusIcon !== null ? (
                  <StatusIcon
                    size={12}
                    className={status.icon === 'spin' ? 'animate-spin' : undefined}
                    aria-hidden="true"
                  />
                ) : (
                  <StatusDot tone={status.tone} size="xs" />
                )}
                <span className={status.tone === 'neutral' ? 'text-muted-foreground' : undefined}>
                  {status.label}
                </span>
              </span>
            </Button>
            <div className="hidden shrink-0 items-center gap-0.5 pr-1 group-focus-within/tree-row:flex group-hover/tree-row:flex touch-or-compact:flex coarse:gap-2">
              {participant.sessionId !== null && onOpenSession !== undefined ? (
                <IconButton
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  label={`Open chat for ${label}`}
                  onClick={() => onOpenSession(participant.sessionId as string)}
                  className="size-6 text-muted-foreground touch-or-compact:size-11 hover:text-foreground"
                >
                  <ChatCircle size={13} aria-hidden="true" />
                </IconButton>
              ) : null}
              {participant.sessionId !== null && onOpenSplit !== undefined ? (
                <IconButton
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  label={`Open ${label} in split`}
                  onClick={() => onOpenSplit(participant.sessionId as string)}
                  className="size-6 text-muted-foreground touch-or-compact:size-11 hover:text-foreground"
                >
                  <Columns size={13} aria-hidden="true" />
                </IconButton>
              ) : null}
            </div>
          </div>
        );
        return (
          <DisplayTarget
            key={participant.id}
            input={{
              id: `coord-participant:${participant.id}`,
              domain: 'coordination.participant',
              kind: participant.role,
              surface: 'inspector',
              payload: participant,
              context: { compact: false },
            }}
            fallback={row}
          />
        );
      })}
    </div>
  );
}
