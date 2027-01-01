import { Button, defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ClockCounterClockwise } from '@phosphor-icons/react';

export const ResumeToggle = defineSurface('shell.resumeToggle', ResumeToggleView);

/**
 * Opens the past-conversation list. On a phone it is a square beside the workspace
 * card rather than a second full-width row.
 */
function ResumeToggleView({
  shown,
  phone,
  bare = false,
  onToggle,
}: {
  /** False for a harness that cannot list past conversations. */
  readonly shown: boolean;
  readonly phone: boolean;
  /** Drop the outline when a surrounding surface already frames it. */
  readonly bare?: boolean | undefined;
  readonly onToggle: () => void;
}) {
  if (!shown) return null;
  return (
    <Button
      type="button"
      variant={bare ? 'ghost' : 'outline'}
      size="xs"
      data-ui="onboarding-resume-toggle"
      aria-label="Resume past conversation"
      onClick={onToggle}
      className={cn(
        'shrink-0 gap-1.5 rounded-lg text-ui-xs font-medium text-muted-foreground hover:text-foreground',
        phone
          ? 'h-auto w-14 rounded-xl px-0'
          : 'h-7.5 w-full px-2.5 touch-or-compact:h-11 @[520px]/thread:w-auto',
      )}
    >
      <ClockCounterClockwise size={phone ? 18 : 12} aria-hidden="true" />
      {phone ? null : <span>Resume</span>}
    </Button>
  );
}
