import type { ComponentProps, ReactNode } from 'react';
import { Info } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button.tsx';
import { cn } from '@/lib/utils.ts';

/** A titled block inside the detail panel. */
export function ControlSection({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <section className={cn('space-y-2', className)}>
      <h3 className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </section>
  );
}

/**
 * The visible reason a control is disabled.
 *
 * Text, not a tooltip: the persona's rule is a button the harness cannot honour
 * must say so where the user is already looking.
 */
export function DisabledReason({
  reason,
  className,
}: {
  reason: string | null;
  className?: string | undefined;
}) {
  if (reason === null) return null;
  return (
    <p className={cn('flex items-start gap-1.5 text-ui-2xs text-muted-foreground', className)}>
      <Info size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span>{reason}</span>
    </p>
  );
}

/**
 * A button that is DISABLED rather than absent when it cannot be honoured.
 *
 * `reason` doubles as the accessible explanation: it is rendered as text beside
 * the control and repeated as the button's `title`, so the button never lies
 * about being available.
 */
export function GatedButton({
  reason,
  children,
  className,
  ...props
}: ComponentProps<typeof Button> & { reason: string | null }) {
  const blocked = reason !== null;

  return (
    <div className={cn('space-y-1', className)}>
      <Button {...props} disabled={(props.disabled ?? false) || blocked} title={reason ?? undefined}>
        {children}
      </Button>
      <DisabledReason reason={reason} />
    </div>
  );
}
