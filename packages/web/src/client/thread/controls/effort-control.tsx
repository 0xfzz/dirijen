import type { Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { defineSurface, OptionListItem } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { useSessionSync } from '../../hooks/app-context.tsx';
import { handleRovingItemFocus, handleRovingListKeyDown } from '../../lib/roving-focus.ts';
import { useAction } from './action.ts';
import { availability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { RefusalNotice } from './refusal.tsx';

/** One selectable thinking/effort level, in the harness's own vocabulary. */
export interface EffortLevelChoice {
  id: string;
  name?: string;
  detail?: string;
}

/** The thought config option a session advertises, when it advertises one. */
function thoughtOption(session: Session) {
  return (session.configOptions ?? []).find((option) => option.category === 'thought');
}

/**
 * The levels this session can be put into right now.
 *
 * Learned beats declared, mirroring core: the thought option's choices (or
 * the `availableEfforts` core derived from them) describe the CURRENT
 * model; the adapter's statically declared levels are the fallback for
 * harnesses whose levels are fixed. An empty list means the model offers
 * no adjustable thinking level — the control renders nothing at all.
 */
export function effortLevelsOf(
  session: Session,
  adapter: ControlProps<SessionApi>['adapter'],
): EffortLevelChoice[] {
  const thought = thoughtOption(session);
  if (thought?.type === 'select' && (thought.choices?.length ?? 0) > 0) {
    return (thought.choices ?? []).map((choice) => ({
      id: choice.value,
      name: choice.name,
      ...(choice.detail !== undefined ? { detail: choice.detail } : {}),
    }));
  }
  const learned = session.availableEfforts;
  if (learned !== undefined && learned.length > 0) return learned;
  return adapter?.effort?.levels ?? [];
}

interface EffortPickerBodyProps extends ControlProps<Pick<SessionApi, 'setEffort'>> {
  onApplied?: (() => void) | undefined;
  /** False inside a tab, which already names the section. */
  heading?: boolean | undefined;
}

/** Under an unset choice, what the harness says it is using. */
function currently(current: string | null, reported: string | null): string | undefined {
  return current === null && reported !== null ? `Currently ${reported}` : undefined;
}

const EffortPickerBody = defineSurface('session.effortPicker', EffortPickerBodyView);

/**
 * The thinking/effort selector body, shared by the composer effort pill.
 * One row per level the current model offers, plus the harness default.
 */
function EffortPickerBodyView({
  client,
  session,
  adapter,
  onApplied,
  heading: showHeading = true,
}: EffortPickerBodyProps) {
  const { upsertSession } = useSessionSync();
  const gate = availability(adapter, 'effort');
  const blocked = !gate.available;
  const levels = effortLevelsOf(session, adapter);
  const heading = thoughtOption(session)?.name ?? 'Thinking level';

  const action = useAction();
  const busy = blocked || action.pending;

  const current = session.effort ?? null;
  const reported = session.activeEffort ?? null;
  const selectedLevelIndex = current === null ? -1 : levels.findIndex((level) => level.id === current);
  const defaultTabStop = current === null || selectedLevelIndex < 0;

  const apply = (value: string | null): void => {
    action.run(async () => {
      const updated = await client.setEffort(session.id, { effort: value });
      upsertSession(updated);
      onApplied?.();
      const msg =
        value === null ? 'Thinking level reset to harness default.' : `Thinking level set to ${value}.`;
      return msg;
    });
  };

  return (
    <div className="space-y-2.5">
      {showHeading ? <div className="text-ui-xs font-medium text-foreground">{heading}</div> : null}

      {reported !== null && reported !== current && (showHeading || current !== null) ? (
        <div className="text-ui-xs text-muted-foreground">
          Active: <span className="type-identifier text-foreground">{reported}</span>
        </div>
      ) : null}

      {blocked ? (
        <DisabledReason reason={gate.reason} />
      ) : (
        <div
          role="listbox"
          aria-label={heading}
          data-roving-list
          onKeyDown={handleRovingListKeyDown}
          className={cn('flex flex-col gap-0.5', showHeading && 'max-h-56 overflow-y-auto')}
        >
          <OptionListItem
            data-roving-item
            role="option"
            tabIndex={defaultTabStop ? 0 : -1}
            onFocus={handleRovingItemFocus}
            label="Harness default"
            description={showHeading ? undefined : currently(current, reported)}
            selected={current === null}
            disabled={busy}
            onClick={() => apply(null)}
          />
          {levels.map((level) => (
            <OptionListItem
              key={level.id}
              data-roving-item
              role="option"
              tabIndex={current === level.id ? 0 : -1}
              onFocus={handleRovingItemFocus}
              label={level.name ?? level.id}
              description={level.detail}
              selected={current === level.id}
              disabled={busy}
              onClick={() => apply(level.id)}
            />
          ))}
        </div>
      )}

      <RefusalNotice refusal={action.refusal} />
    </div>
  );
}

/** The composer's thinking-level control; plugins replace or wrap it as `composer.effort`. */
export const ComposerEffort = defineSurface('composer.effort', ComposerEffortView);

function ComposerEffortView({ client, session, adapter }: ControlProps<Pick<SessionApi, 'setEffort'>>) {
  return <EffortPickerBody client={client} session={session} adapter={adapter} heading={false} />;
}
