import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetBody,
  SheetClose,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Toast,
  ToastViewport,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  useToast,
} from '@dirijen/web-sdk/ui';
import { CaretDown, FolderSimple, Trash } from '@phosphor-icons/react';
import { useState } from 'react';
import { GallerySection } from './shared.tsx';

const TOAST_VARIANTS = ['default', 'info', 'success', 'warning', 'destructive'] as const;

export function OverlaysSection() {
  const toast = useToast();
  const [dialogSize, setDialogSize] = useState<'default' | 'wide' | null>(null);
  const [sheetSide, setSheetSide] = useState<'left' | 'right' | 'bottom' | 'responsive' | null>(null);
  const [wrapLines, setWrapLines] = useState(true);
  const [density, setDensity] = useState('compact');
  return (
    <GallerySection
      id="overlays"
      title="Dialog, Sheet, Popover, DropdownMenu, Tooltip & Toast"
      description="dialog.tsx, sheet.tsx, popover.tsx, dropdown-menu.tsx, tooltip.tsx, and toast.tsx."
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setDialogSize('default')}>
          Open Dialog
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setDialogSize('wide')}>
          Open Wide Dialog
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setSheetSide('left')}>
          Open Left Sheet
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setSheetSide('right')}>
          Open Right Sheet
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setSheetSide('bottom')}>
          Open Bottom Sheet
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setSheetSide('responsive')}>
          Open Responsive Sheet
        </Button>

        <Popover>
          <PopoverTrigger variant="outline" size="sm" className="gap-1.5">
            <span>Open Popover</span>
            <CaretDown size={12} aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent variant="compact" className="w-64 space-y-2">
            <div className="text-ui-sm font-medium">Viewport-clamped Popover</div>
            <p className="type-caption text-muted-foreground">Escapes cleanly or closes via PopoverClose.</p>
            <div className="flex justify-end">
              <PopoverClose>Close</PopoverClose>
            </div>
          </PopoverContent>
        </Popover>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" className="gap-1.5">
              <span>Open Menu</span>
              <CaretDown size={12} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent>
              <DropdownMenuLabel>Actions</DropdownMenuLabel>
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => toast.push('Selected Rename', 'info')}>
                  <FolderSimple size={14} aria-hidden="true" />
                  <span>Open folder</span>
                  <DropdownMenuShortcut>⌘O</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuCheckboxItem checked={wrapLines} onCheckedChange={setWrapLines}>
                  Wrap lines
                </DropdownMenuCheckboxItem>
                <DropdownMenuRadioGroup value={density} onValueChange={setDensity}>
                  <DropdownMenuRadioItem value="compact">Compact</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="comfortable">Comfortable</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <span>Export as…</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem>Markdown</DropdownMenuItem>
                    <DropdownMenuItem>JSON</DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => toast.push('Triggered Delete', 'warning')}
              >
                <Trash size={14} aria-hidden="true" />
                <span>Delete</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenu>

        <TooltipProvider delayDuration={350}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="sm">
                Hover Tooltip
              </Button>
            </TooltipTrigger>
            <TooltipContent>Tooltip using --z-popover</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {TOAST_VARIANTS.map((variant) => (
            <Button
              key={variant}
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => toast.push(`Triggered ${variant} toast`, variant)}
            >
              {`Trigger ${variant} toast`}
            </Button>
          ))}
        </div>
        <ToastViewport inline className="grid w-full items-stretch gap-2 sm:grid-cols-2">
          {TOAST_VARIANTS.map((variant) => (
            <Toast
              key={variant}
              variant={variant}
              action={variant === 'info' ? { label: 'Undo', onClick: () => {} } : undefined}
              onDismiss={() => {}}
            >
              {`Toast variant="${variant}" preview`}
            </Toast>
          ))}
        </ToastViewport>
      </div>

      <Dialog
        open={dialogSize !== null}
        size={dialogSize ?? 'default'}
        onOpenChange={(open) => {
          if (!open) setDialogSize(null);
        }}
        aria-label="Gallery Dialog Preview"
      >
        <DialogHeader>
          <div className="min-w-0 flex-1">
            <DialogTitle>{dialogSize === 'wide' ? 'Wide Dialog' : 'Default Dialog'}</DialogTitle>
            <DialogDescription>
              Native top-layer dialog with bottom-sheet adaptation on mobile.
            </DialogDescription>
          </div>
          <DialogClose onClick={() => setDialogSize(null)} />
        </DialogHeader>
        <DialogBody>
          <p className="type-body-secondary text-muted-foreground">
            DialogBody content stays scrollable inside bounds.
          </p>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => setDialogSize(null)}>
            Close
          </Button>
        </DialogFooter>
      </Dialog>

      <Sheet
        open={sheetSide !== null}
        side={sheetSide ?? 'right'}
        onOpenChange={(open) => {
          if (!open) setSheetSide(null);
        }}
        aria-label="Gallery Sheet Preview"
      >
        <SheetHeader variant="default">
          <div className="min-w-0 flex-1">
            <SheetTitle>{`Sheet (${sheetSide ?? 'right'})`}</SheetTitle>
            <SheetDescription>Drawer backed by native modal dialog.</SheetDescription>
          </div>
          <SheetClose onClick={() => setSheetSide(null)} />
        </SheetHeader>
        <SheetBody>
          <p className="type-body-secondary text-muted-foreground">SheetBody scrollable region.</p>
        </SheetBody>
        <SheetFooter>
          <Button type="button" variant="outline" onClick={() => setSheetSide(null)}>
            Done
          </Button>
        </SheetFooter>
      </Sheet>
    </GallerySection>
  );
}
