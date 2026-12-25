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
  Overridable,
} from '@dirijen/web-sdk/ui';
import type { FormEvent, ReactNode } from 'react';
import { type Refusal, RefusalNotice } from '../thread/controls/refusal.tsx';

export interface FormDialogProps {
  readonly overridableId: string;
  readonly overridableProps: Record<string, unknown>;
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
  readonly footerClassName?: string | undefined;
  readonly footerStart?: ReactNode;
  readonly cancelLabel?: string | undefined;
  readonly submitLabel: string;
  readonly pendingLabel: string;
  readonly submitDisabled?: boolean | undefined;
  readonly buttonSize?: 'sm' | 'default' | undefined;
  readonly children: ReactNode;
}

export function FormDialog({
  overridableId,
  overridableProps,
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
  footerClassName,
  footerStart,
  cancelLabel = 'Cancel',
  submitLabel,
  pendingLabel,
  submitDisabled = false,
  buttonSize,
  children,
}: FormDialogProps) {
  const content = (
    <>
      <RefusalNotice refusal={refusal} />
      {children}
    </>
  );

  return (
    <Overridable
      id={overridableId}
      props={overridableProps}
      fallback={() => (
        <Dialog
          open={open}
          dismissOnBackdrop={!pending}
          onOpenChange={(next) => {
            if (!next && pending) return;
            onOpenChange(next);
          }}
          {...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel })}
        >
          <DialogHeader>
            <div className="min-w-0 flex-1">
              <DialogTitle className={titleClassName}>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </div>
            <DialogClose
              disabled={pending}
              {...(closeLabel === undefined ? {} : { label: closeLabel })}
              onClick={() => {
                if (!pending) onOpenChange(false);
              }}
            />
          </DialogHeader>

          <form noValidate onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
            <DialogBody className={bodyClassName}>
              {contentClassName === undefined ? content : <div className={contentClassName}>{content}</div>}
            </DialogBody>

            <DialogFooter className={footerClassName}>
              {footerStart}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size={buttonSize}
                  onClick={() => onOpenChange(false)}
                  disabled={pending}
                >
                  {cancelLabel}
                </Button>
                <Button
                  type="submit"
                  size={buttonSize}
                  loading={pending}
                  disabled={pending || submitDisabled}
                >
                  {pending ? pendingLabel : submitLabel}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </Dialog>
      )}
    />
  );
}
