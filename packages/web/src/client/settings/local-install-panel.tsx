import { Badge, Button, Checkbox, Field, IconButton, Input, Label } from '@dirijen/web-sdk/ui';
import { Plus, X } from '@phosphor-icons/react';
import { type FormEvent, useRef } from 'react';

export interface LocalInstallPreview {
  readonly id: string;
  readonly displayName: string;
  readonly version?: string | undefined;
  readonly tags: readonly string[];
  readonly emptyTagLabel: string;
}

export interface LocalInstallPanelProps {
  readonly title: string;
  readonly description: string;
  readonly pathLabel: string;
  readonly pathPlaceholder: string;
  readonly inputId: string;
  readonly overwriteId: string;
  readonly installPath: string;
  readonly installError: string | null;
  readonly overwriteInstall: boolean;
  readonly preview: LocalInstallPreview | null;
  readonly previewing?: boolean | undefined;
  readonly installing: boolean;
  readonly onInstallPathChange: (value: string) => void;
  readonly onInstallBlur: () => void;
  readonly onOverwriteChange: (checked: boolean) => void;
  readonly onRunInstall: (previewOnly: boolean, onMissingPath: () => void) => Promise<void>;
  readonly onClose?: (() => void) | undefined;
}

/**
 * Compact collapsible local-directory install panel shared by Plugins and Harnesses settings.
 */
export function LocalInstallPanel({
  title,
  description,
  pathLabel,
  pathPlaceholder,
  inputId,
  overwriteId,
  installPath,
  installError,
  overwriteInstall,
  preview,
  previewing = false,
  installing,
  onInstallPathChange,
  onInstallBlur,
  onOverwriteChange,
  onRunInstall,
  onClose,
}: LocalInstallPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const focusInput = (): void => {
    inputRef.current?.focus();
  };

  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface-panel p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-ui-sm font-medium text-foreground">{title}</div>
          <div className="text-ui-xs text-muted-foreground">{description}</div>
        </div>
        {onClose ? (
          <IconButton label="Close install panel" size="icon-sm" variant="ghost" onClick={onClose}>
            <X size={14} aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>

      <form
        noValidate
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          void onRunInstall(false, focusInput);
        }}
        className="space-y-3"
      >
        <Field label={pathLabel} htmlFor={inputId} required error={installError}>
          <Input
            ref={inputRef}
            id={inputId}
            value={installPath}
            required
            disabled={installing}
            onChange={(e) => onInstallPathChange(e.target.value)}
            onBlur={onInstallBlur}
            placeholder={pathPlaceholder}
            enterKeyHint="go"
            spellCheck={false}
            autoComplete="off"
            className="touch-or-compact:text-ui-xl"
          />
        </Field>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Checkbox
              id={overwriteId}
              checked={overwriteInstall}
              disabled={installing}
              onCheckedChange={(checked) => onOverwriteChange(checked === true)}
            />
            <Label htmlFor={overwriteId} className="cursor-pointer text-ui-xs text-muted-foreground">
              Overwrite existing installation
            </Label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={installing || previewing}
              onClick={() => void onRunInstall(true, focusInput)}
            >
              {previewing ? 'Previewing…' : 'Preview'}
            </Button>
            <Button type="submit" size="sm" disabled={installing || previewing} className="gap-1.5">
              <Plus size={14} aria-hidden="true" />
              <span>{installing ? 'Installing…' : 'Install'}</span>
            </Button>
          </div>
        </div>
        {preview !== null ? (
          <div className="space-y-2 rounded-md bg-background/60 p-2.5 text-ui-xs">
            <div className="font-medium text-foreground">
              {preview.displayName} ({preview.id}
              {preview.version ? ` v${preview.version}` : ''})
            </div>
            <div className="flex flex-wrap gap-1">
              {preview.tags.length === 0 ? (
                <Badge variant="outline" size="sm">
                  {preview.emptyTagLabel}
                </Badge>
              ) : (
                preview.tags.map((tag) => (
                  <Badge key={tag} variant="secondary" size="sm">
                    {tag}
                  </Badge>
                ))
              )}
            </div>
          </div>
        ) : null}
      </form>
    </div>
  );
}
