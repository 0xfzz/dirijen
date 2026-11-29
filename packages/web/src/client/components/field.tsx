import { cloneElement, isValidElement, type ReactElement, type ReactNode, useId } from 'react';
import { Label } from '@/components/ui/label.tsx';
import { cn } from '@/lib/utils.ts';

interface FieldChildProps {
  id?: string | undefined;
  'aria-describedby'?: string | undefined;
  'aria-invalid'?: boolean | undefined;
}

export interface FieldProps {
  label: string;
  hint?: string | undefined;
  error?: string | null | undefined;
  htmlFor?: string | undefined;
  className?: string | undefined;
  children: ReactNode;
}

/**
 * Form field container: label, single control, optional hint or error.
 *
 * Injects `id` and `aria-describedby` onto a direct element child when `htmlFor`
 * is omitted, keeping every form dialog and panel uniform and accessible.
 */
export function Field({ label, hint, error, htmlFor, className, children }: FieldProps) {
  const generatedId = useId();
  const controlId = htmlFor ?? generatedId;
  const hasError = error !== undefined && error !== null && error !== '';
  const descriptionId = hint !== undefined || hasError ? `${controlId}-desc` : undefined;

  const content = isValidElement<FieldChildProps>(children)
    ? cloneElement(children as ReactElement<FieldChildProps>, {
        id: (children.props as FieldChildProps).id ?? controlId,
        ...(descriptionId === undefined ? {} : { 'aria-describedby': descriptionId }),
        ...(hasError ? { 'aria-invalid': true } : {}),
      })
    : children;

  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={controlId} className="block text-ui-sm font-medium text-foreground">
        {label}
      </Label>
      {content}
      {hasError ? (
        <p id={descriptionId} role="alert" className="text-ui-2xs text-destructive">
          {error}
        </p>
      ) : hint === undefined ? null : (
        <p id={descriptionId} className="text-ui-2xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}
