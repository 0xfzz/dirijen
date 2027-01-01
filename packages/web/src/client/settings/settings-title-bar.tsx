import { DialogClose, DialogHeader, DialogTitle, defineSurface, IconButton } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretLeft } from '@phosphor-icons/react';

export const SettingsTitleBar = defineSurface('settingsPane.titleBar', SettingsTitleBarView);

/** Settings header. On a phone the title is centred between equal back and close slots, like the sheets. */
function SettingsTitleBarView({
  title,
  phone,
  onBack,
  onClose,
}: {
  readonly title: string;
  readonly phone: boolean;
  readonly onBack: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  return (
    <DialogHeader borderless className="h-12.5 py-0 px-2 compact:px-4">
      {phone || onBack !== undefined ? (
        <div className="flex size-11 shrink-0 items-center justify-center">
          {onBack === undefined ? null : (
            <IconButton label="Back to settings" data-ui="settings-back" size="icon-touch" onClick={onBack}>
              <CaretLeft size={18} aria-hidden="true" />
            </IconButton>
          )}
        </div>
      ) : null}
      <div className={cn('min-w-0 flex-1 truncate', phone && 'text-center')}>
        <DialogTitle className="type-settings-title text-ui-settings">{title}</DialogTitle>
      </div>
      <div className="flex size-11 shrink-0 items-center justify-center">
        <DialogClose label="Close settings" onClick={onClose} />
      </div>
    </DialogHeader>
  );
}
