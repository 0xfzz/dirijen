/**
 * Expressive 2-color lifecycle creature: renders the procedural mascot with a
 * living state posture, directional eyes, optional tooltip/name/bubble, and
 * role flair, shared by the dock, stage, glance card, and story strip.
 */

import { type CoordRunDto, crewBadgeExtensionPoint } from '@dirijen/web-sdk/client';
import { useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { type AgentAvatarExpression, type AgentAvatarLook, cn, hashAgentSeed } from '@dirijen/web-sdk/ui';
import type { Icon } from '@phosphor-icons/react';
import { Binoculars, Check, CheckSquare, Flask, MagnifyingGlass, Star, Wrench } from '@phosphor-icons/react';
import type { CSSProperties } from 'react';
import { useEffect, useRef, useState } from 'react';
import { ConnectedAgentAvatar } from '../connected-agent-avatar.tsx';
import type { CrewMotion } from './crew-shared.ts';
import { type CrewLifecycleState, type CrewParticipantView, crewBubble, crewStateLabel } from './model.ts';

export type CrewLabelsMode = 'hover' | 'active' | 'always';

const STATE_DWELL_MS = 350;

export interface CrewCreatureProps {
  readonly view: CrewParticipantView;
  readonly size?: number | undefined;
  readonly motion: CrewMotion;
  readonly labels: CrewLabelsMode;
  readonly roleFlair: boolean;
  readonly showBubble?: boolean | undefined;
  readonly showLabel?: boolean | undefined;
  readonly subtitle?: string | undefined;
  readonly dimmed?: boolean | undefined;
  readonly sidebarHighlight?: boolean | undefined;
  readonly sidebarSelected?: boolean | undefined;
  readonly connected?: boolean | undefined;
  readonly thanks?: boolean | undefined;
  readonly hovered?: boolean | undefined;
  readonly handoffLook?: AgentAvatarLook | undefined;
  readonly expressionOverride?: AgentAvatarExpression | undefined;
  readonly surface?: 'dock' | 'world' | undefined;
  readonly run?: CoordRunDto | null | undefined;
  readonly stateCount?: number | undefined;
}

function useDwelledState(state: CrewLifecycleState): CrewLifecycleState {
  const [displayState, setDisplayState] = useState(state);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (state === displayState) return;
    if (state === 'needs-you' || displayState === 'needs-you') {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
      setDisplayState(state);
      return;
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setDisplayState(state);
    }, STATE_DWELL_MS);
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [displayState, state]);

  return displayState;
}

function expressionForState(
  state: CrewLifecycleState,
  participantState: CrewParticipantView['participant']['state'],
  connected: boolean,
): AgentAvatarExpression {
  if (!connected) return 'closed';
  switch (state) {
    case 'needs-you':
      return 'wide';
    case 'reporting':
    case 'completed':
      return 'happy';
    case 'failed':
      return participantState === 'cancelled' ? 'droopy' : 'dizzy';
    default:
      return 'default';
  }
}

function defaultLook(view: CrewParticipantView): AgentAvatarLook {
  if (view.state === 'needs-you') return { x: 0, y: 0 };
  if (view.state === 'listening' && !view.isCoordinator) return { x: -0.55, y: 0.08 };
  if (view.state === 'working') return { x: 0.12, y: -0.22 };
  if (view.state === 'delegating' || view.state === 'reporting') return { x: 0.45, y: 0 };
  return { x: 0, y: 0 };
}

export function roleFlairIcon(role: string): { readonly icon: Icon; readonly label: string } | undefined {
  const normalized = role.toLowerCase();
  if (/(coord|lead|orchestr)/.test(normalized)) return { icon: Star, label: 'Coordinator' };
  if (/(research|scout|explor|search)/.test(normalized))
    return { icon: MagnifyingGlass, label: 'Researcher' };
  if (/(review|audit|critic)/.test(normalized)) return { icon: CheckSquare, label: 'Reviewer' };
  if (/(test|qa|verify)/.test(normalized)) return { icon: Flask, label: 'Tester' };
  if (/(implement|build|engineer|code|dev)/.test(normalized)) return { icon: Wrench, label: 'Builder' };
  if (/(greet|host)/.test(normalized)) return { icon: Binoculars, label: 'Greeter' };
  return undefined;
}

function labelVisibility(view: CrewParticipantView, labels: CrewLabelsMode): 'always' | 'hover' {
  if (labels === 'always') return 'always';
  if (
    labels === 'active' &&
    (view.state === 'needs-you' ||
      view.state === 'working' ||
      view.state === 'delegating' ||
      view.state === 'reporting' ||
      view.state === 'spawning')
  ) {
    return 'always';
  }
  return 'hover';
}

export function CrewCreature({
  view,
  size = 44,
  motion,
  labels,
  roleFlair,
  showBubble = false,
  showLabel = true,
  subtitle,
  dimmed = false,
  sidebarHighlight = false,
  sidebarSelected = false,
  connected = true,
  thanks = false,
  hovered = false,
  handoffLook,
  expressionOverride,
  surface = 'dock',
  run = null,
  stateCount,
}: CrewCreatureProps) {
  const [pointerLook, setPointerLook] = useState<AgentAvatarLook | null>(null);
  const badgeContributions = useExtensionContributions(crewBadgeExtensionPoint);
  const dwelledState = useDwelledState(view.state);
  const shownView: CrewParticipantView =
    dwelledState === view.state
      ? view
      : {
          ...view,
          state: dwelledState,
          stateLabel: crewStateLabel({
            state: dwelledState,
            participant: view.participant,
            pendingAsk: view.pendingAsk,
          }),
          bubble: crewBubble({
            state: dwelledState,
            participant: view.participant,
            askKind: view.pendingAsk?.message.kind,
          }),
        };
  const defaultDirection = defaultLook(shownView);
  const look = pointerLook ?? handoffLook ?? defaultDirection;
  const expression =
    expressionOverride ?? expressionForState(shownView.state, shownView.participant.state, connected);
  const seed = hashAgentSeed(`${shownView.avatarId}:${shownView.id}`);
  const duration = 2100 + (seed % 900);
  const delay = -(seed % duration);
  const labelMode = labelVisibility(shownView, labels);
  const flair = roleFlair ? roleFlairIcon(shownView.roleLabel) : undefined;
  const FlairIcon = flair?.icon;
  const longRunning =
    (shownView.state === 'working' || shownView.state === 'delegating') && shownView.elapsedMs >= 120_000;
  const needsGlyph = shownView.pendingAsk?.message.kind === 'question' ? '?' : '!';
  const style = {
    ['--crew-creature-duration' as string]: `${duration}ms`,
    ['--crew-creature-delay' as string]: `${delay}ms`,
  } as CSSProperties;

  const microBubbleText =
    shownView.bubble ??
    (shownView.state !== 'needs-you' && shownView.recentStateCue !== null
      ? shownView.recentStateCue
      : undefined);
  const statePulseActive = shownView.state !== 'needs-you' && shownView.recentStateCue !== null;
  const badgeContext = {
    surface,
    participant: shownView.participant,
    ...(run !== undefined ? { run } : {}),
    ...(stateCount !== undefined ? { stateCount } : {}),
  };
  const customBadges = badgeContributions.filter(
    (entry) => entry.spec.when === undefined || entry.spec.when(badgeContext),
  );

  return (
    <span
      data-ui="crew-creature"
      data-state={shownView.state}
      data-motion={motion}
      data-expression={expression}
      data-dimmed={dimmed ? 'true' : undefined}
      data-sidebar-highlight={sidebarHighlight ? 'true' : undefined}
      data-sidebar-selected={sidebarSelected ? 'true' : undefined}
      data-thanks={thanks ? 'true' : undefined}
      data-hovered={hovered ? 'true' : undefined}
      data-state-pulse={statePulseActive ? 'true' : undefined}
      data-long-running={longRunning ? 'true' : undefined}
      data-connected={connected ? 'true' : 'false'}
      data-ui-actor-id={shownView.id}
      className={cn(
        'crew-creature group/crew relative inline-flex flex-col items-center gap-1 select-none',
        dimmed && 'crew-creature-dimmed',
        motion === 'still' && 'crew-motion-still',
        motion === 'calm' && 'crew-motion-calm',
      )}
      style={style}
      onPointerMove={(event) => {
        if (motion === 'still') return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        const y = ((event.clientY - rect.top) / rect.height) * 2 - 1;
        setPointerLook({ x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)) });
      }}
      onPointerLeave={() => setPointerLook(null)}
    >
      {showBubble && microBubbleText !== undefined ? (
        <span className="crew-bubble" data-ui="crew-bubble" aria-hidden="true">
          {microBubbleText}
        </span>
      ) : null}

      <span
        className={cn(
          'crew-creature-body relative inline-flex items-center justify-center rounded-2xl transition-[transform,box-shadow] duration-(--duration-normal) ease-(--ease-standard)',
          shownView.state === 'needs-you' && 'crew-creature-needs',
        )}
      >
        <ConnectedAgentAvatar
          id={shownView.avatarId}
          role={shownView.role}
          size={size}
          animation="none"
          expression={expression}
          look={look}
        />
        {shownView.state === 'needs-you' ? (
          <span
            className="crew-needs-chip crew-state-dot absolute -right-0.5 -bottom-0.5 inline-flex size-3.5 items-center justify-center rounded-full border border-warning-border bg-warning-soft text-ui-2xs font-bold text-warning"
            data-ui="crew-needs-chip"
            data-tone="warning"
            aria-hidden="true"
          >
            {needsGlyph}
          </span>
        ) : null}
        {shownView.state === 'completed' ? (
          <span
            className="crew-state-dot absolute -right-0.5 -bottom-0.5 inline-flex size-2.5 items-center justify-center rounded-full border border-card bg-positive text-card"
            data-ui="crew-state-dot"
            data-tone="success"
            aria-hidden="true"
          >
            <Check size={7} weight="bold" aria-hidden="true" />
          </span>
        ) : null}
        {shownView.state === 'failed' ? (
          <span
            className="crew-state-dot absolute -right-0.5 -bottom-0.5 size-2 rounded-full border border-card bg-destructive/80"
            data-ui="crew-state-dot"
            data-tone="danger"
            aria-hidden="true"
          />
        ) : null}
        {FlairIcon !== undefined ? (
          <span
            className="crew-role-flair absolute -top-0.5 -right-0.5 inline-flex size-4 items-center justify-center rounded-full border border-border bg-card text-muted-foreground"
            title={`${flair?.label ?? ''} role`}
            aria-hidden="true"
          >
            <FlairIcon size={9} />
          </span>
        ) : null}
        {shownView.hasDeliverable && customBadges.length === 0 ? (
          <span
            className="crew-deliverable-dot absolute bottom-0 left-1/2 size-2 -translate-x-1/2 rounded-full border border-card bg-positive"
            data-ui="crew-deliverable-dot"
            aria-hidden="true"
          />
        ) : null}
        {customBadges.length > 0 ? (
          <span
            className="crew-plugin-badges pointer-events-none absolute -bottom-1 left-1/2 flex -translate-x-1/2 items-center gap-0.5"
            data-ui="crew-plugin-badges"
          >
            {customBadges.slice(0, 2).map((entry) => (
              <span key={entry.id}>{entry.spec.render(badgeContext)}</span>
            ))}
          </span>
        ) : null}
      </span>

      {showLabel ? (
        <span
          className={cn(
            'crew-creature-label relative max-w-24 truncate text-center text-ui-2xs leading-none text-muted-foreground',
            labelMode === 'hover' ? 'crew-label-hover' : 'opacity-100',
          )}
          data-ui="crew-creature-name"
        >
          {shownView.name}
        </span>
      ) : null}

      {showLabel && subtitle !== undefined && subtitle !== '' ? (
        <span
          className={cn(
            'crew-creature-subtitle max-w-28 truncate text-center text-[0.625rem] leading-none text-muted-foreground/75',
            labelMode === 'hover' ? 'crew-label-hover' : 'opacity-100',
          )}
        >
          {subtitle}
        </span>
      ) : null}

      <span className="crew-tooltip" role="tooltip" data-ui="crew-tooltip">
        <span className="block text-ui-xs font-semibold text-foreground">
          {`${shownView.name} · ${shownView.roleLabel}`}
        </span>
        <span className="mt-0.5 block text-ui-2xs text-muted-foreground">
          {`${shownView.stateLabel} · ${shownView.elapsedLabel}`}
        </span>
        {shownView.intent !== '' ? (
          <span className="mt-1 block text-ui-2xs leading-ui-tight text-foreground/85">
            {shownView.intent}
          </span>
        ) : null}
      </span>
    </span>
  );
}

export interface CrewMosaicProps {
  readonly views: readonly CrewParticipantView[];
  readonly size?: number | undefined;
  readonly motion?: CrewMotion | undefined;
  readonly connected?: boolean | undefined;
  readonly className?: string | undefined;
}

export function CrewMosaic({
  views,
  size = 30,
  motion = 'lively',
  connected = true,
  className,
}: CrewMosaicProps) {
  const picks: (CrewParticipantView | undefined)[] = [views[0], views[1], views[2], views[3]];
  return (
    <span
      data-ui="crew-mosaic"
      data-motion={motion}
      aria-hidden="true"
      className={cn('crew-mosaic grid grid-cols-2 gap-[1px]', className)}
      style={{ width: size, height: size }}
    >
      {picks.map((view, index) =>
        view === undefined ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed 2x2 mosaic cells
          <span key={`empty-${index}`} className="rounded-full bg-muted/60" />
        ) : (
          <span
            key={view.id}
            className="crew-mosaic-cell flex items-center justify-center overflow-hidden rounded-full bg-muted/40"
          >
            <ConnectedAgentAvatar
              id={view.avatarId}
              role={view.role}
              size={Math.round(size / 2.2)}
              animation="none"
              expression={connected ? 'default' : 'closed'}
            />
          </span>
        ),
      )}
    </span>
  );
}
