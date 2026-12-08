import type { PluginInstallPreview } from '@dirijen/web-sdk/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Field,
  Input,
  Label,
} from '@dirijen/web-sdk/ui';
import { Plus } from '@phosphor-icons/react';
import { type FormEvent, useRef } from 'react';

export interface PluginInstallCardProps {
  readonly installPath: string;
  readonly installError: string | null;
  readonly overwriteInstall: boolean;
  readonly preview: PluginInstallPreview | null;
  readonly installing: boolean;
  readonly onInstallPathChange: (value: string) => void;
  readonly onInstallBlur: () => void;
  readonly onOverwriteChange: (checked: boolean) => void;
  readonly onRunInstall: (previewOnly: boolean, onMissingPath: () => void) => Promise<void>;
}

export function PluginInstallCard({
  installPath,
  installError,
  overwriteInstall,
  preview,
  installing,
  onInstallPathChange,
  onInstallBlur,
  onOverwriteChange,
  onRunInstall,
}: PluginInstallCardProps) {
  const installInputRef = useRef<HTMLInputElement>(null);
  const focusInstallInput = (): void => {
    installInputRef.current?.focus();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-ui-md">Install local plugin</CardTitle>
        <CardDescription>
          Inspect requested capabilities before installing a plugin directory.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            void onRunInstall(false, focusInstallInput);
          }}
          className="space-y-3"
        >
          <Field label="Plugin directory path" htmlFor="plugin-install-path" required error={installError}>
            <Input
              ref={installInputRef}
              id="plugin-install-path"
              value={installPath}
              required
              disabled={installing}
              onChange={(e) => onInstallPathChange(e.target.value)}
              onBlur={onInstallBlur}
              placeholder="e.g. /opt/dirijen-plugins/my-plugin"
              enterKeyHint="go"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Checkbox
                id="plugin-install-overwrite"
                checked={overwriteInstall}
                disabled={installing}
                onCheckedChange={(checked) => onOverwriteChange(checked === true)}
              />
              <Label
                htmlFor="plugin-install-overwrite"
                className="cursor-pointer text-ui-xs text-muted-foreground"
              >
                Overwrite existing installation
              </Label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={installing}
                onClick={() => void onRunInstall(true, focusInstallInput)}
              >
                Preview
              </Button>
              <Button type="submit" size="sm" disabled={installing} className="gap-1.5">
                <Plus size={14} aria-hidden="true" />
                <span>{installing ? 'Installing…' : 'Install'}</span>
              </Button>
            </div>
          </div>
          {preview !== null ? (
            <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3 text-ui-xs">
              <div className="font-medium text-foreground">
                {preview.displayName} ({preview.id} v{preview.version})
              </div>
              <div className="flex flex-wrap gap-1">
                {preview.capabilities.length === 0 ? (
                  <Badge variant="outline">No elevated capabilities</Badge>
                ) : (
                  preview.capabilities.map((cap) => (
                    <Badge key={cap} variant="secondary">
                      {cap}
                    </Badge>
                  ))
                )}
              </div>
            </div>
          ) : null}
        </form>
      </CardContent>
    </Card>
  );
}
