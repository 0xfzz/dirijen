/**
 * The visible result of an answer attempt.
 *
 * This is the one place an `Acceptance` becomes pixels, and it is deliberately
 * calibrated: a routine `accepted` is a quiet one-line `role="status"`
 * confirmation (the block settles a beat later, so flashing a multi-line
 * assertive alert box would be pure layout thrash), while every refusal is a
 * full `role="alert"` explanation that can never read as success. The tone is
 * carried in `data-tone` too, so a test (or a screenshot diff) can assert the
 * distinction without parsing prose.
 */

import { Alert, AlertDescription } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CheckCircle, Info, Warning, WarningCircle } from '@phosphor-icons/react';
import type { AnswerFeedback, FeedbackTone } from './acceptance.ts';

/* Every `-soft` fill is paired with its design-system `-border` hairline, so
 * the banner keeps a crisp edge in both themes instead of washing out. */
const TONE_CLASS: Record<FeedbackTone, string> = {
  success: 'border-positive-border bg-positive-soft text-foreground',
  info: 'border-info-border bg-info-soft text-foreground',
  warning: 'border-warning-border bg-warning-soft text-foreground',
  error: 'border-destructive-border bg-destructive-soft text-foreground',
};

const TONE_ICON = {
  success: <CheckCircle size={15} className="shrink-0 text-positive" aria-hidden="true" />,
  info: <Info size={15} className="shrink-0 text-info" aria-hidden="true" />,
  warning: <Warning size={15} className="shrink-0 text-warning" aria-hidden="true" />,
  error: <WarningCircle size={15} className="shrink-0 text-destructive" aria-hidden="true" />,
} as const;

export function FeedbackBanner({ feedback }: { feedback: AnswerFeedback }) {
  if (feedback.ok) {
    return (
      <Alert
        role="status"
        data-tone={feedback.tone}
        data-ok="true"
        className={cn('items-center gap-2 rounded-lg px-3 py-1.5', TONE_CLASS[feedback.tone])}
      >
        {TONE_ICON[feedback.tone]}
        <AlertDescription className="flex flex-wrap items-baseline gap-x-2 text-ui-sm">
          <span className="font-medium text-foreground">{feedback.headline}</span>
          <span data-untrusted="text" className="text-ui-xs text-muted-foreground">
            {feedback.body}
          </span>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert
      role="alert"
      data-tone={feedback.tone}
      data-ok="false"
      className={cn('items-start gap-2 rounded-lg px-3 py-2', TONE_CLASS[feedback.tone])}
    >
      {TONE_ICON[feedback.tone]}
      <AlertDescription className="text-ui-sm">
        <span className="block font-medium text-foreground">{feedback.headline}</span>
        <span
          data-untrusted="text"
          className="mt-0.5 block text-ui-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]"
        >
          {feedback.body}
        </span>
      </AlertDescription>
    </Alert>
  );
}
