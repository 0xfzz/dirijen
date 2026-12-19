/**
 * Run roster tree: layout-free parent/child rendering with keyboard tree
 * navigation, queue positions, and lifecycle metadata.
 */

import type { CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import {
  Badge,
  Button,
  IconButton,
  StatusDot,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretDown, CaretRight, ChatCircle, Columns, GitBranch } from '@phosphor-icons/react';
import { useMemo, useRef, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import {
  clearParticipantHover,
  setParticipantHover,
  useParticipantHover,
} from '../lib/participant-hover-store.ts';
import { ConnectedAgentAvatar, participantAvatarId } from './connected-agent-avatar.tsx';
import { participantStateMeta } from './registry.ts';

export interface ParticipantTreeProps {
  readonly participants: readonly CoordParticipantDto[];
  readonly messages: readonly CoordMessageDto[];
  readonly selfParticipant?: CoordParticipantDto | null | undefined;
  readonly selectedId: string | null;
  readonly onSelect: (participantId: string) => void;
  readonly onOpenSession?: ((sessionId: string) => void) | undefined;
  readonly onOpenSplit?: ((sessionId: string) => void) | undefined;
  readonly rootLabel?: string | undefined;
}

interface FlatNode {
  readonly participant: CoordParticipantDto;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly queuePosition?: number | undefined;
  readonly pendingAsks: number;
}

function turnLabel(participant: CoordParticipantDto): string {
  return participant.caps !== undefined
    ? `${participant.turnCount}/${participant.caps.maxTurnsPerParticipant}`
    : `${participant.turnCount}`;
}

function conciseStateLabel(
  participant: CoordParticipantDto,
  queuePosition: number | undefined,
  pendingAsks: number,
  unmetDepCount: number,
): string {
  if (participant.state === 'queued') {
    if (unmetDepCount > 0) return `Waiting on ${unmetDepCount}`;
    return queuePosition !== undefined ? `Queued #${queuePosition}` : 'Queued';
  }
  if (participant.state === 'running') return `Running · T${turnLabel(participant)}`;
  if (participant.state === 'waiting') {
    return participant.turnCount > 0 ? `Waiting · T${turnLabel(participant)}` : 'Waiting';
  }
  if (participant.state === 'blocked' || pendingAsks > 0) return 'Needs reply';
  if (participant.state === 'completed') return 'Done';
  if (participant.state === 'failed') return 'Failed';
  if (participant.state === 'cancelled') return 'Cancelled';
  return participantStateMeta(participant.state).label;
}

function stateToneClass(tone: string): string {
  if (tone === 'info') return 'text-info';
  if (tone === 'success') return 'text-positive';
  if (tone === 'warning') return 'text-warning';
  if (tone === 'danger') return 'text-destructive';
  return 'text-muted-foreground';
}

export function ParticipantTree({
  participants,
  messages,
  selfParticipant,
  selectedId,
  onSelect,
  onOpenSession,
  onOpenSplit,
  rootLabel,
}: ParticipantTreeProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const hover = useParticipantHover();
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());

  const stateById = useMemo(
    () => new Map(participants.map((participant) => [participant.id, participant.state])),
    [participants],
  );

  const pendingByAddress = useMemo(() => {
    const counts = new Map<string, number>();
    for (const message of messages) {
      if (
        (message.kind === 'question' || message.kind === 'escalation') &&
        (message.status === 'pending' || message.status === 'delivered')
      ) {
        counts.set(message.from, (counts.get(message.from) ?? 0) + 1);
      }
    }
    return counts;
  }, [messages]);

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

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, CoordParticipantDto[]>();
    for (const participant of participants) {
      const list = map.get(participant.parentId) ?? [];
      list.push(participant);
      map.set(participant.parentId, list);
    }
    return map;
  }, [participants]);

  const nodes = useMemo<FlatNode[]>(() => {
    const ids = new Set(participants.map((participant) => participant.id));
    // Anchor at the real run root; a child session being viewed must stay in
    // its parent's subtree instead of being hoisted to depth 0.
    const root =
      participants.find(
        (participant) => participant.parentId === null && participant.role === 'coordinator',
      ) ??
      participants.find((participant) => participant.parentId === null) ??
      null;
    const topLevel: CoordParticipantDto[] = [];
    if (root !== null) topLevel.push(root);
    for (const participant of participants) {
      if (participant.id === root?.id) continue;
      if (participant.parentId === null || !ids.has(participant.parentId)) topLevel.push(participant);
    }
    const flat: FlatNode[] = [];
    const visited = new Set<string>();
    const visit = (participant: CoordParticipantDto, depth: number): void => {
      if (visited.has(participant.id)) return;
      visited.add(participant.id);
      const children = (childrenByParent.get(participant.id) ?? []).filter(
        (child) => child.id !== participant.id,
      );
      const isCollapsed = collapsed.has(participant.id);
      flat.push({
        participant,
        depth,
        hasChildren: children.length > 0,
        queuePosition: queuePositions.get(participant.id),
        pendingAsks: pendingByAddress.get(participant.address) ?? 0,
      });
      if (!isCollapsed) {
        for (const child of children) visit(child, depth + 1);
      }
    };
    for (const node of topLevel) visit(node, 0);
    return flat;
  }, [childrenByParent, collapsed, participants, pendingByAddress, queuePositions]);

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
      className="space-y-0.5"
    >
      {nodes.map((node) => {
        const participant = node.participant;
        const meta = participantStateMeta(participant.state);
        const StateIcon = meta.icon;
        const isRootCoordinator = participant.parentId === null && participant.role === 'coordinator';
        const isViewing = selfParticipant != null && participant.id === selfParticipant.id;
        const label = isRootCoordinator
          ? participant.name?.trim() || (isViewing ? rootLabel?.trim() || 'You' : participant.role)
          : participant.name?.trim() || participant.role;
        const secondary = isRootCoordinator ? 'coordinator' : participant.role;
        const selected = participant.id === selectedId;
        const unmetDepCount =
          participant.state === 'queued' && participant.dependsOn !== undefined
            ? participant.dependsOn.filter((depId) => {
                const st = stateById.get(depId);
                return st !== 'completed' && st !== 'failed' && st !== 'cancelled';
              }).length
            : 0;
        const stateLabel = conciseStateLabel(
          participant,
          node.queuePosition,
          node.pendingAsks,
          unmetDepCount,
        );
        const row = (
          <div
            className={cn(
              'group/tree-row relative flex items-center gap-0.5 rounded-md transition-colors',
              selected ? 'bg-sidebar-accent/80' : 'hover:bg-sidebar-accent/50',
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
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                tabIndex={-1}
                aria-label={collapsed.has(participant.id) ? `Expand ${label}` : `Collapse ${label}`}
                onClick={() => toggleCollapsed(participant.id)}
                className="size-5 shrink-0 p-0 text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent touch-or-compact:size-9"
              >
                {collapsed.has(participant.id) ? (
                  <CaretRight size={10} aria-hidden="true" />
                ) : (
                  <CaretDown size={10} aria-hidden="true" />
                )}
              </Button>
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
              className="h-auto min-h-10 min-w-0 flex-1 justify-start gap-2 rounded-md bg-transparent px-2 py-1.5 text-left font-normal hover:bg-transparent aria-[expanded=true]:bg-transparent active:bg-transparent touch-or-compact:min-h-11"
              data-selected={selected ? 'true' : undefined}
            >
              <span className="relative flex size-6 shrink-0 items-center justify-center">
                <ConnectedAgentAvatar
                  id={participantAvatarId(participant)}
                  role={participant.role}
                  size={24}
                  animation="none"
                />
                <span
                  className={cn(
                    'absolute -right-0.5 -bottom-0.5 flex size-3.5 items-center justify-center rounded-full border border-sidebar bg-sidebar',
                    stateToneClass(meta.tone),
                  )}
                  aria-hidden="true"
                >
                  <StateIcon
                    size={9}
                    className={participant.state === 'running' ? 'animate-spin' : undefined}
                  />
                </span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate text-ui-xs font-medium text-foreground">{label}</span>
                  {participant.adapterId !== null ? (
                    <HarnessGlyph adapterId={participant.adapterId} size={12} />
                  ) : null}
                  {participant.workspace !== undefined ? (
                    <GitBranch
                      size={11}
                      className="shrink-0 text-muted-foreground"
                      aria-label="Isolated worktree"
                    />
                  ) : null}
                  {isViewing ? (
                    <span
                      className="inline-flex shrink-0 items-center gap-1 text-ui-2xs font-normal text-muted-foreground"
                      title="Currently open session"
                    >
                      <StatusDot tone="info" size="xs" />
                      Viewing
                    </span>
                  ) : null}
                  {node.pendingAsks > 0 ? (
                    <Badge variant="warning-subtle" size="sm" className="shrink-0 text-ui-2xs tabular-nums">
                      {`${node.pendingAsks} ask`}
                    </Badge>
                  ) : null}
                </span>
                <span className="block truncate text-ui-2xs text-muted-foreground">
                  {`${secondary} · ${stateLabel}`}
                </span>
              </span>
            </Button>
            <div className="hidden shrink-0 items-center gap-0.5 pr-1 group-focus-within/tree-row:flex group-hover/tree-row:flex touch-or-compact:hidden">
              {participant.sessionId !== null && onOpenSession !== undefined ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      label={`Open chat for ${label}`}
                      tabIndex={-1}
                      onClick={() => onOpenSession(participant.sessionId as string)}
                      className="size-6 text-muted-foreground hover:text-foreground"
                    >
                      <ChatCircle size={13} aria-hidden="true" />
                    </IconButton>
                  </TooltipTrigger>
                  <TooltipContent>Open chat</TooltipContent>
                </Tooltip>
              ) : null}
              {participant.sessionId !== null && onOpenSplit !== undefined ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      label={`Open ${label} in split`}
                      tabIndex={-1}
                      onClick={() => onOpenSplit(participant.sessionId as string)}
                      className="size-6 text-muted-foreground hover:text-foreground"
                    >
                      <Columns size={13} aria-hidden="true" />
                    </IconButton>
                  </TooltipTrigger>
                  <TooltipContent>Open in split</TooltipContent>
                </Tooltip>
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
