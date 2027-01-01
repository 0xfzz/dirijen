/**
 * A touch picker sheet as a short menu: each setting is a row showing its
 * current value, and tapping it turns the sheet into that setting's page.
 */
import { Button } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { SheetTitleBar } from './sheet-title-bar.tsx';

export interface SheetMenuPage {
  readonly id: string;
  readonly label: string;
  /** The current choice, shown on the menu row. */
  readonly value: string;
  /** A mark shown beside the value, such as the assistant's. */
  readonly icon?: ReactNode;
  /** A long list: the page takes a tall sheet and scrolls its own content. */
  readonly fill?: boolean;
  readonly content: ReactNode;
}

/** Height the sheet needs for the open page. */
export function sheetMenuSize(pages: readonly SheetMenuPage[], openId: string | null): 'content' | 'tall' {
  return pages.find((page) => page.id === openId)?.fill === true ? 'tall' : 'content';
}

export function SheetMenu({
  title,
  closeLabel,
  onClose,
  pages,
  openId,
  onOpenPage,
  footer,
}: {
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly pages: readonly SheetMenuPage[];
  /** `null` shows the menu itself. */
  readonly openId: string | null;
  readonly onOpenPage: (id: string | null) => void;
  /** Sits under the menu rows. */
  readonly footer?: ReactNode;
}) {
  const open = pages.find((page) => page.id === openId);
  return (
    <>
      <SheetTitleBar
        title={title}
        page={open?.label}
        closeLabel={closeLabel}
        onClose={onClose}
        onBack={open === undefined ? undefined : () => onOpenPage(null)}
      />
      <div
        data-ui="sheet-menu-content"
        className={cn(
          'flex min-h-0 flex-col px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]',
          // A long list scrolls inside itself so its search stays put.
          open?.fill === true ? 'flex-1' : 'flex-auto gap-1 overflow-y-auto overscroll-contain',
        )}
      >
        {open === undefined ? (
          <>
            {pages.map((page) => (
              <Button
                key={page.id}
                type="button"
                variant="ghost"
                size="touch"
                align="start"
                data-ui="sheet-menu-row"
                data-page={page.id}
                onClick={() => onOpenPage(page.id)}
                className="w-full shrink-0 px-2.5 font-normal"
              >
                <span className="shrink-0">{page.label}</span>
                <span className="ml-auto flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  {page.icon}
                  <span className="truncate">{page.value}</span>
                </span>
                <CaretRight size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              </Button>
            ))}
            {footer}
          </>
        ) : (
          open.content
        )}
      </div>
    </>
  );
}
