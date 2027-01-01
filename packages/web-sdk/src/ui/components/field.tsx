import {
  cloneElement,
  createContext,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useContext,
  useId,
} from 'react';
import { cn } from '../lib/utils.ts';
import { Label } from './ui/label.tsx';

export interface FieldControlAttributes {
  id: string;
  'aria-describedby'?: string | undefined;
  'aria-invalid'?: boolean | undefined;
  'aria-required'?: boolean | undefined;
}

const FieldControlContext = createContext<FieldControlAttributes | null>(null);

/**
 * Read accessible attributes (`id`, `aria-describedby`, `aria-invalid`, `aria-required`)
 * from an enclosing `<Field>` when the form control sits inside a layout wrapper
 * rather than being `<Field>`'s direct child element.
 */
export function useFieldControl(): FieldControlAttributes | undefined {
  return useContext(FieldControlContext) ?? undefined;
}

interface FieldChildProps {
  id?: string | undefined;
  'aria-describedby'?: string | undefined;
  'aria-invalid'?: boolean | undefined;
  'aria-required'?: boolean | undefined;
}

export interface FieldProps {
  label: string;
  hint?: string | undefined;
  error?: string | null | undefined;
  required?: boolean | undefined;
  htmlFor?: string | undefined;
  /** Hide the visual label while keeping id/description wiring (for custom label layouts). */
  hideLabel?: boolean | undefined;
  className?: string | undefined;
  children: ReactNode;
}

const NATIVE_CONTROL_TAGS = new Set(['input', 'textarea', 'select']);

/**
 * Form field container: label (with optional required marker), single control,
 * persistent format hint, and accessible validation error.
 *
 * Injects `id`, `aria-describedby`, `aria-invalid`, and `aria-required` onto a
 * direct control child and exposes the same attributes via `useFieldControl()`
 * for composite layouts (such as an input paired with an inline button).
 */
export function Field({
  label,
  hint,
  error,
  required = false,
  htmlFor,
  hideLabel = false,
  className,
  children,
}: FieldProps) {
  const generatedId = useId();
  const canInjectDirectChild =
    isValidElement<FieldChildProps>(children) &&
    children.type !== Fragment &&
    (typeof children.type !== 'string' || NATIVE_CONTROL_TAGS.has(children.type));
  const childProps = canInjectDirectChild ? (children.props as FieldChildProps) : undefined;
  const controlId = htmlFor ?? childProps?.id ?? generatedId;
  const hasError = error !== undefined && error !== null && error !== '';
  const hasHint = hint !== undefined && hint !== '';
  const hintId = hasHint ? `${controlId}-hint` : undefined;
  const errorId = hasError ? `${controlId}-error` : undefined;
  const describedByParts = [hintId, errorId].filter((part): part is string => part !== undefined);
  const describedBy = describedByParts.length > 0 ? describedByParts.join(' ') : undefined;

  const fieldControlProps: FieldControlAttributes = {
    id: controlId,
    ...(describedBy === undefined ? {} : { 'aria-describedby': describedBy }),
    ...(hasError ? { 'aria-invalid': true } : {}),
    ...(required ? { 'aria-required': true } : {}),
  };

  const mergedDescribedBy =
    [childProps?.['aria-describedby'], describedBy]
      .filter((part): part is string => part !== undefined && part !== '')
      .join(' ') || undefined;

  const content = canInjectDirectChild
    ? cloneElement(children as ReactElement<FieldChildProps>, {
        id: controlId,
        ...(mergedDescribedBy === undefined ? {} : { 'aria-describedby': mergedDescribedBy }),
        ...(hasError ? { 'aria-invalid': true } : {}),
        ...(required ? { 'aria-required': true } : {}),
      })
    : children;

  return (
    <FieldControlContext.Provider value={fieldControlProps}>
      <div data-slot="field" className={cn('space-y-1.5', className)}>
        {hideLabel ? null : (
          <Label
            htmlFor={controlId}
            size="default"
            className="flex items-center gap-1 text-foreground touch-or-compact:text-ui-md"
          >
            <span>{label}</span>
            {required ? (
              <>
                <span aria-hidden="true" className="text-destructive">
                  *
                </span>
                <span className="sr-only">(required)</span>
              </>
            ) : null}
          </Label>
        )}
        {content}
        {hasHint ? (
          <p id={hintId} className={cn('text-muted-foreground', 'type-caption')}>
            {hint}
          </p>
        ) : null}
        {hasError ? (
          <p id={errorId} role="alert" className={cn('text-destructive', 'type-caption')}>
            {error}
          </p>
        ) : null}
      </div>
    </FieldControlContext.Provider>
  );
}
