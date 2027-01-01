import type { PluginInstallPreview } from '@dirijen/web-sdk/contracts';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Label,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, CheckCircle, Plus, WarningCircle } from '@phosphor-icons/react';
import { type FormEvent, useId, useRef } from 'react';
import { LocalInstallPanel } from '../settings/local-install-panel.tsx';
import type { PluginInstalledResult } from './use-plugins-manager.ts';

export interface PluginInstallCardProps {
  readonly installPath: string;
  readonly installError: string | null;
  readonly overwriteInstall: boolean;
  readonly preview: PluginInstallPreview | null;
  readonly previewing?: boolean | undefined;
  readonly installing: boolean;
  readonly onInstallPathChange: (value: string) => void;
  readonly onInstallBlur: () => void;
  readonly onOverwriteChange: (checked: boolean) => void;
  readonly onRunInstall: (previewOnly: boolean, onMissingPath: () => void) => Promise<void>;
  readonly onClose?: (() => void) | undefined;
}

export interface PluginInstallDialogProps extends PluginInstallCardProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Version of the installed plugin with the previewed id; set means the install would replace it. */
  readonly existingVersion?: string | null | undefined;
  /** Last successful install; the dialog stays on its result until it is closed. */
  readonly installed?: PluginInstalledResult | null | undefined;
}

type PluginSummary = Pick<
  PluginInstallPreview,
  'id' | 'displayName' | 'version' | 'capabilities' | 'requires'
>;

/**
 * A failed preview, shown where the person is already working. Only the server's
 * message is available (no structured issue list), so the panel shows that message
 * verbatim rather than inventing per-issue chips.
 */
function ManifestErrorPanel({ message }: { readonly message: string }) {
  const isManifest = /manifest/i.test(message);
  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface-subtle p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-ui-sm font-medium text-foreground">
          {isManifest ? 'Manifest error' : 'Install error'}
        </span>
        {isManifest ? <span className="text-ui-xs text-muted-foreground">invalid manifest</span> : null}
      </div>
      <p className="text-ui-xs text-muted-foreground">Resolve this before installing.</p>
      <Alert variant="warning" size="compact">
        <WarningCircle size={14} className="text-warning" aria-hidden="true" />
        <AlertDescription>
          {isManifest ? `Could not preview this plugin: ${message}` : message}
        </AlertDescription>
      </Alert>
    </div>
  );
}

function PluginPreviewBox({ plugin, status }: { readonly plugin: PluginSummary; readonly status: string }) {
  return (
    <div className="space-y-1 rounded-lg border border-border bg-surface-subtle p-3 text-ui-xs">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium text-foreground">{plugin.displayName}</span>
        <span className="text-muted-foreground">{status}</span>
      </div>
      <div className="pt-1 text-muted-foreground">Requested capabilities</div>
      <div className="flex flex-wrap gap-1">
        {plugin.capabilities.length === 0 ? (
          <Badge variant="outline" size="sm">
            No elevated capabilities
          </Badge>
        ) : (
          plugin.capabilities.map((cap) => (
            <Badge key={cap} variant="outline" size="sm">
              {cap}
            </Badge>
          ))
        )}
      </div>
      {plugin.requires.length > 0 ? (
        <div className="pt-0.5 text-muted-foreground">{`Requires: ${plugin.requires.join(', ')}`}</div>
      ) : null}
    </div>
  );
}

function installStatusLabel(
  preview: PluginInstallPreview | null,
  installed: PluginInstalledResult | null,
  existingVersion: string | null,
): string {
  if (installed) return `v${installed.version} · installed`;
  if (preview === null) return '';
  if (existingVersion !== null) return `v${preview.version} · already installed v${existingVersion}`;
  return `v${preview.version}`;
}

function InstallPrimaryButton({
  formId,
  installed,
  preview,
  previewing,
  installing,
  installError,
  replacing,
  overwriteInstall,
  onClose,
}: {
  readonly formId: string;
  readonly installed: PluginInstalledResult | null;
  readonly preview: PluginInstallPreview | null;
  readonly previewing: boolean;
  readonly installing: boolean;
  readonly installError: string | null;
  readonly replacing: boolean;
  readonly overwriteInstall: boolean;
  readonly onClose: () => void;
}) {
  if (installed !== null) {
    return (
      <Button type="button" size="sm" onClick={onClose}>
        Close
      </Button>
    );
  }
  if (preview === null) {
    return (
      <Button
        type="submit"
        form={formId}
        variant="outline"
        size="sm"
        loading={previewing}
        disabled={installing}
        className="gap-1.5"
      >
        {installError === null ? null : <ArrowsClockwise size={14} aria-hidden="true" />}
        <span>{installError === null ? 'Preview' : 'Retry validation'}</span>
      </Button>
    );
  }
  return (
    <Button
      type="submit"
      form={formId}
      variant={replacing ? 'destructive' : 'default'}
      size="sm"
      loading={installing}
      disabled={previewing || (replacing && !overwriteInstall)}
      className="gap-1.5"
    >
      {replacing ? null : <Plus size={14} aria-hidden="true" />}
      <span>{replacing ? 'Overwrite and install' : 'Install after review'}</span>
    </Button>
  );
}

function InstallNotice({
  installed,
  conflictingId,
  overwriteInstall,
}: {
  readonly installed: PluginInstalledResult | null;
  /** Id of the installed plugin this install would replace; null for a fresh install. */
  readonly conflictingId: string | null;
  readonly overwriteInstall: boolean;
}) {
  if (installed !== null) {
    return (
      <Alert variant="success" size="compact">
        <CheckCircle size={14} className="text-positive" aria-hidden="true" />
        <AlertDescription>
          {installed.restartRequired
            ? 'Installed successfully. Restart the server to load the new plugin version.'
            : 'Installed successfully.'}
        </AlertDescription>
      </Alert>
    );
  }
  if (conflictingId !== null && !overwriteInstall) {
    return (
      <Alert variant="warning" size="compact">
        <WarningCircle size={14} className="text-warning" aria-hidden="true" />
        <AlertDescription>
          {`A plugin with id ${conflictingId} already exists. Enable overwrite to replace the installed version.`}
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert variant="warning" size="compact">
      <WarningCircle size={14} className="text-warning" aria-hidden="true" />
      <AlertDescription>
        Installing adds this plugin to the current server. Restart is required if it was already loaded.
      </AlertDescription>
    </Alert>
  );
}

/**
 * One primary action per state: Preview -> Install after review -> Overwrite and install,
 * with a result view after a successful install. Preview never installs, so a directory is
 * always inspected before it is written.
 */
export function PluginInstallDialog({
  open,
  onOpenChange,
  installPath,
  installError,
  overwriteInstall,
  preview,
  previewing = false,
  installing,
  existingVersion = null,
  installed = null,
  onInstallPathChange,
  onInstallBlur,
  onOverwriteChange,
  onRunInstall,
  onClose,
}: PluginInstallDialogProps) {
  const formId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const focusInput = (): void => {
    inputRef.current?.focus();
  };
  const closeDialog = (): void => {
    onClose?.();
    onOpenChange(false);
  };

  const replacing = preview !== null && existingVersion !== null;
  const summary: PluginSummary | null = installed ?? preview;
  const status = installStatusLabel(preview, installed, existingVersion);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose?.();
        onOpenChange(next);
      }}
      size="card"
      aria-label="Install local plugin"
      data-slot="plugin-install-dialog"
      className="w-115 max-w-full"
    >
      <DialogHeader className="h-12 border-b-0 px-4 py-0">
        <DialogTitle>Install local plugin</DialogTitle>
        <DialogClose label="Close install dialog" onClick={closeDialog} />
      </DialogHeader>
      <DialogBody className="space-y-3 px-4 pt-0 pb-3">
        <DialogDescription>
          Inspect the plugin manifest and requested capabilities before installing.
        </DialogDescription>
        <form
          id={formId}
          noValidate
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            void onRunInstall(preview === null, focusInput);
          }}
          className="space-y-3"
        >
          <Field label="Plugin directory path" htmlFor="plugin-install-path" required>
            <Input
              ref={inputRef}
              id="plugin-install-path"
              value={installPath}
              required
              aria-invalid={installError === null ? undefined : true}
              disabled={installing || installed !== null}
              onChange={(e) => onInstallPathChange(e.target.value)}
              onBlur={onInstallBlur}
              placeholder="e.g. /opt/dirijen-plugins/my-plugin or @scope/my-plugin"
              enterKeyHint="go"
              spellCheck={false}
              autoComplete="off"
              className="touch-or-compact:text-ui-xl"
            />
          </Field>
          {installError === null || installed !== null ? null : <ManifestErrorPanel message={installError} />}
          {summary === null ? null : <PluginPreviewBox plugin={summary} status={status} />}
          {replacing && installed === null ? (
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
                Replace installed version
              </Label>
            </div>
          ) : null}
          <InstallNotice
            installed={installed}
            conflictingId={replacing ? preview.id : null}
            overwriteInstall={overwriteInstall}
          />
        </form>
      </DialogBody>
      <DialogFooter borderless>
        {installed === null ? (
          <Button type="button" variant="outline" size="sm" onClick={closeDialog}>
            Cancel
          </Button>
        ) : null}
        <InstallPrimaryButton
          formId={formId}
          installed={installed}
          preview={preview}
          previewing={previewing}
          installing={installing}
          installError={installError}
          replacing={replacing}
          overwriteInstall={overwriteInstall}
          onClose={closeDialog}
        />
      </DialogFooter>
    </Dialog>
  );
}

export function PluginInstallCard({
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
}: PluginInstallCardProps) {
  return (
    <LocalInstallPanel
      title="Install plugin"
      description="Inspect requested capabilities before installing a plugin directory, or a package already installed on this host."
      pathLabel="Plugin directory or package name"
      pathPlaceholder="e.g. /opt/dirijen-plugins/my-plugin or @scope/my-plugin"
      inputId="plugin-install-path"
      overwriteId="plugin-install-overwrite"
      installPath={installPath}
      installError={installError}
      overwriteInstall={overwriteInstall}
      preview={
        preview === null
          ? null
          : {
              id: preview.id,
              displayName: preview.displayName,
              version: preview.version,
              tags: preview.capabilities,
              emptyTagLabel: 'No elevated capabilities',
            }
      }
      previewing={previewing}
      installing={installing}
      onInstallPathChange={onInstallPathChange}
      onInstallBlur={onInstallBlur}
      onOverwriteChange={onOverwriteChange}
      onRunInstall={onRunInstall}
      onClose={onClose}
    />
  );
}
