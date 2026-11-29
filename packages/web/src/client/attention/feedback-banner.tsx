/**
 * The visible result of an answer attempt.
 *
 * This is the one place an `Acceptance` becomes pixels, and it is deliberately
 * loud for everything except `accepted`: a refused answer must never read like a
 * success. The tone is carried in `data-tone` too, so a test (or a screenshot
 * diff) can assert the distinction without parsing prose.
 */
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { cn } from '@/lib/utils.ts';
import type { AnswerFeedback, FeedbackTone } from './acceptance.ts';

const TONE_CLASS: Record<FeedbackTone, string> = {
  success: 'border-positive/50 bg-positive-soft text-foreground',
  info: 'border-info/50 bg-info-soft text-foreground',
  warning: 'border-warning/60 bg-status-warning-soft text-foreground',
  error: 'border-destructive/50 bg-danger-soft text-destructive',
};

export function FeedbackBanner({ feedback }: { feedback: AnswerFeedback }) {
  return (
    <Alert
      data-tone={feedback.tone}
      data-ok={feedback.ok ? 'true' : 'false'}
      className={cn('items-start gap-2 rounded-md px-3 py-2', TONE_CLASS[feedback.tone])}
    >
      <AlertDescription className="text-ui-sm">
        <span className="block font-medium">{feedback.headline}</span>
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
