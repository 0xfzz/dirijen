import { WireError } from '@dirijen/web-sdk/client';
import { Alert, AlertDescription } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { WarningCircle } from '@phosphor-icons/react';

/**
 * A refusal, as data.
 *
 * Core's own `code`, `message` and `hint` are carried through verbatim — this is
 * the whole of FR-7's UI half. `web` never invents a status mapping (PLAN §11:
 * core has no auth code, so a refusal cannot be a typed 4xx until core ships
 * one), and never rephrases core's remediation: the server chose the status from
 * the code, and that status is shown as the fact it is.
 */
export interface Refusal {
  /**
   * Core's error code, verbatim. `null` means the failure never reached the
   * server (a bad URL, a dropped connection) — we do not make up a code for it.
   */
  code: string | null;
  message: string;
  /** Core's own remediation text, when it supplied one. */
  hint: string | null;
  /** The status the server chose for that code — displayed, never re-derived. */
  status: number | null;
}

export function refusalOf(error: unknown): Refusal {
  if (error instanceof WireError) {
    return { code: error.code, message: error.message, hint: error.hint ?? null, status: error.status };
  }
  if (error instanceof Error) return { code: null, message: error.message, hint: null, status: null };
  return { code: null, message: String(error), hint: null, status: null };
}

/**
 * One refusal, rendered as text.
 *
 * Every string is a React text node: an agent or harness message is never parsed
 * as markup (§8 security acceptance).
 */
export function RefusalNotice({
  refusal,
  className,
}: {
  refusal: Refusal | null;
  className?: string | undefined;
}) {
  if (refusal === null) return null;

  return (
    <Alert variant="destructive" className={cn('py-2', className)}>
      <WarningCircle size={14} aria-hidden="true" />
      <AlertDescription className="space-y-1 text-ui-sm">
        <div className="space-y-1 font-medium text-foreground [overflow-wrap:anywhere]">
          {refusal.message}
        </div>
        {refusal.hint === null ? null : (
          <div className="text-muted-foreground [overflow-wrap:anywhere]">{refusal.hint}</div>
        )}
        <div className="font-mono text-ui-xs text-subtle-foreground [overflow-wrap:anywhere]">
          {refusal.code === null ? 'no core code' : refusal.code}
          {refusal.status === null ? '' : ` · HTTP ${refusal.status}`}
        </div>
      </AlertDescription>
    </Alert>
  );
}

/** A settled success line. Kept separate from a refusal so the two never blur. */
export function NoteLine({ note, className }: { note: string | null; className?: string | undefined }) {
  if (note === null) return null;
  return (
    <p role="status" className={cn('text-ui-2xs text-muted-foreground', className)}>
      {note}
    </p>
  );
}
