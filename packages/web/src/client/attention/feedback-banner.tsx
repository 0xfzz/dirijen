/**
 * The visible result of an answer attempt.
 *
 * This is the one place an `Acceptance` becomes pixels, and it is deliberately
 * loud for everything except `accepted`: a refused answer must never read like a
 * success. The tone is carried in `data-tone` too, so a test (or a screenshot
 * diff) can assert the distinction without parsing prose.
 */

import { Alert, AlertDescription } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CheckCircle, Info, Warning, WarningCircle } from '@phosphor-icons/react';
import type { AnswerFeedback, FeedbackTone } from './acceptance.ts';

const TONE_CLASS: Record<FeedbackTone, string> = {
  success: 'border-positive/25 bg-positive-soft text-foreground',
  info: 'border-info/25 bg-info-soft text-foreground',
  warning: 'border-warning/25 bg-status-warning-soft text-foreground',
  error: 'border-destructive/25 bg-danger-soft text-foreground',
};

const TONE_ICON = {
  success: <CheckCircle size={14} weight="fill" className="shrink-0 text-positive" aria-hidden="true" />,
  info: <Info size={14} weight="fill" className="shrink-0 text-info" aria-hidden="true" />,
  warning: <Warning size={14} weight="fill" className="shrink-0 text-warning" aria-hidden="true" />,
  error: <WarningCircle size={14} weight="fill" className="shrink-0 text-destructive" aria-hidden="true" />,
} as const;

export function FeedbackBanner({ feedback }: { feedback: AnswerFeedback }) {
  return (
    <Alert
      data-tone={feedback.tone}
      data-ok={feedback.ok ? 'true' : 'false'}
      className={cn('items-start gap-2 rounded-lg px-3 py-2 shadow-card', TONE_CLASS[feedback.tone])}
    >
      {TONE_ICON[feedback.tone]}
      <AlertDescription className="text-ui-sm">
        <span className="block font-medium text-foreground">{feedback.headline}</span>
        <span
          data-untrusted="text"
          className="mt-0.5 block text-ui-2xs whitespace-pre-wrap break-words text-muted-foreground [overflow-wrap:anywhere]"
        >
          {feedback.body}
        </span>
      </AlertDescription>
    </Alert>
  );
}
