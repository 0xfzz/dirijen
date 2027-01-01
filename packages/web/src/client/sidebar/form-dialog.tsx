/**
 * Shared modal form shell for sidebar workspace/worktree/pane dialogs. Owns
 * the consistent Dialog/Form/RefusalNotice/Footer scaffold while callers supply
 * fields and submit behavior via `useDialogForm`.
 */
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { FormEvent, ReactNode } from 'react';
import { type Refusal, RefusalNotice } from '../thread/controls/refusal.tsx';

export interface FormDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly ariaLabel?: string | undefined;
  readonly title: ReactNode;
  readonly titleClassName?: string | undefined;
  readonly description: ReactNode;
  readonly closeLabel?: string | undefined;
  readonly refusal: Refusal | null;
  readonly pending: boolean;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  readonly bodyClassName?: string | undefined;
  readonly contentClassName?: string | undefined;
  /** FigCraft Dialog Shell width per form (e.g. 376px); the primitive's size class is the fallback. */
  readonly dialogSize?: 'card' | 'pane' | undefined;
  readonly footerClassName?: string | undefined;
  readonly footerStart?: ReactNode;
  readonly cancelLabel?: string | undefined;
  readonly submitLabel: string;
  readonly submitIcon?: ReactNode | undefined;
  readonly pendingLabel: string;
  readonly submitDisabled?: boolean | undefined;
  /** Submit button size; Cancel and Submit both reach the 44px touch target on touch/compact. */
  readonly buttonSize?: 'compact' | 'sm' | undefined;
  readonly children: ReactNode;
}

export function FormDialog({
  open,
  onOpenChange,
  ariaLabel,
  title,
  titleClassName,
  description,
  closeLabel,
  refusal,
  pending,
  onSubmit,
  bodyClassName,
  contentClassName,
  dialogSize,
  footerClassName,
  footerStart,
  cancelLabel = 'Cancel',
  submitLabel,
  submitIcon,
  pendingLabel,
  submitDisabled = false,
  buttonSize = 'sm',
  children,
}: FormDialogProps) {
  const content = (
    <>
      <DialogDescription>{description}</DialogDescription>
      <RefusalNotice refusal={refusal} />
      {children}
    </>
  );

  return (
    <Dialog
      open={open}
      size={dialogSize}
      dismissOnBackdrop={!pending}
      onOpenChange={(next) => {
        if (!next && pending) return;
        onOpenChange(next);
      }}
      {...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel })}
    >
      {/* FigCraft Dialog Shell draws no header/footer dividers; the card border carries the edge. */}
      <DialogHeader className="border-b-0 pb-3 touch-or-compact:pb-2">
        <DialogTitle className={titleClassName}>{title}</DialogTitle>
        <DialogClose
          disabled={pending}
          {...(closeLabel === undefined ? {} : { label: closeLabel })}
          onClick={() => {
            if (!pending) onOpenChange(false);
          }}
        />
      </DialogHeader>

      <form noValidate onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
        <DialogBody
          className={cn('gap-3 pt-0 pb-1 touch-or-compact:pt-0 touch-or-compact:pb-1', bodyClassName)}
        >
          {contentClassName === undefined ? content : <div className={contentClassName}>{content}</div>}
        </DialogBody>

        <DialogFooter borderless className={footerClassName}>
          {footerStart}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              responsiveTouch
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              {cancelLabel}
            </Button>
            <Button
              type="submit"
              size={buttonSize}
              responsiveTouch
              loading={pending}
              disabled={pending || submitDisabled}
            >
              {submitIcon}
              {pending ? pendingLabel : submitLabel}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
