import type { PluginInstallPreview } from '@dirijen/web-sdk/contracts';
import { LocalInstallPanel } from '../settings/local-install-panel.tsx';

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
      title="Install local plugin"
      description="Inspect requested capabilities before installing a plugin directory."
      pathLabel="Plugin directory path"
      pathPlaceholder="e.g. /opt/dirijen-plugins/my-plugin"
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
