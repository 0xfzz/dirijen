/**
 * The one header every phone sheet view wears: the title holds its place, and
 * back and close take equal slots either side of it.
 */
import { IconButton, SheetClose, SheetTitle } from '@dirijen/web-sdk/ui';
import { CaretLeft } from '@phosphor-icons/react';

export function SheetTitleBar({
  title,
  page,
  closeLabel,
  onClose,
  onBack,
}: {
  /** The dialog's name; drawn unless a page is open. */
  readonly title: string;
  /** Heading of the open page, when the sheet has one. */
  readonly page?: string | undefined;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly onBack?: (() => void) | undefined;
}) {
  return (
    <div data-sheet-drag-handle="" className="flex h-12 shrink-0 items-center gap-1 px-2">
      <div className="flex size-11 shrink-0 items-center justify-center">
        {onBack === undefined ? null : (
          <IconButton label={`Back to ${title}`} size="icon-touch" onClick={onBack}>
            <CaretLeft size={18} aria-hidden="true" />
          </IconButton>
        )}
      </div>
      <div className={page === undefined ? 'min-w-0 flex-1 truncate text-center' : 'sr-only'}>
        <SheetTitle className="type-settings-title">{title}</SheetTitle>
      </div>
      {page === undefined ? null : (
        <h3 className="m-0 min-w-0 flex-1 truncate text-center type-settings-title text-foreground">
          {page}
        </h3>
      )}
      <div className="flex size-11 shrink-0 items-center justify-center">
        <SheetClose label={closeLabel} onClick={onClose} />
      </div>
    </div>
  );
}
