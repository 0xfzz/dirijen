import type { AdapterInstallPreview } from '@dirijen/web-sdk/contracts';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { LocalInstallPanel } from '../settings/local-install-panel.tsx';

function previewTags(preview: AdapterInstallPreview): string[] {
  const capabilities = preview.capabilities ?? {};
  const enabled = Object.entries(capabilities)
    .filter(([, value]) => value === true)
    .map(([name]) => name);
  const tags = preview.tier === undefined ? enabled : [preview.tier, ...enabled];
  if (preview.probe?.installed === false) tags.push('binary not installed');
  if (preview.probe?.installed === true && preview.probe.version) tags.push(`found ${preview.probe.version}`);
  return tags;
}

export interface HarnessInstallCardProps {
  readonly installPath: string;
  readonly installError: string | null;
  readonly overwriteInstall: boolean;
  readonly preview: AdapterInstallPreview | null;
  readonly previewing: boolean;
  readonly installing: boolean;
  readonly onInstallPathChange: (value: string) => void;
  readonly onInstallBlur: () => void;
  readonly onOverwriteChange: (checked: boolean) => void;
  readonly onRunInstall: (previewOnly: boolean, onMissingPath: () => void) => Promise<void>;
  readonly onClose?: (() => void) | undefined;
}

export const HarnessInstallCard = defineSurface('harnesses.installCard', HarnessInstallCardView);

/**
 * Install a harness from a directory, a single module file, or a package name.
 *
 * Preview is the default path: the host validates the directory, parses its
 * manifest, loads the module, and probes the binary BEFORE anything is written, so
 * a broken harness cannot be installed by accident.
 */
function HarnessInstallCardView({
  installPath,
  installError,
  overwriteInstall,
  preview,
  previewing,
  installing,
  onInstallPathChange,
  onInstallBlur,
  onOverwriteChange,
  onRunInstall,
  onClose,
}: HarnessInstallCardProps) {
  return (
    <LocalInstallPanel
      title="Install a harness"
      description="Point at a BYO harness directory, a single module file, or a package name. Preview loads and probes it without installing."
      pathLabel="Harness path or package"
      pathPlaceholder="e.g. /workspace/my-harness or @acme/dirijen-harness"
      inputId="harness-install-path"
      overwriteId="harness-install-overwrite"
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
              tags: previewTags(preview),
              emptyTagLabel: 'No declared capabilities',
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
