import { Button, defineSurface, EmptyState } from '@dirijen/web-sdk/ui';
import { Plus, SquaresFour } from '@phosphor-icons/react';
import type { ReactNode } from 'react';

/** True only when the host explicitly reports a missing harness control plane. */
export function harnessControlPlaneUnavailable(error: string | null): boolean {
  return error !== null && /control plane/i.test(error);
}

export function HarnessesInstallGate({
  error,
  open,
  children,
}: {
  readonly error: string | null;
  readonly open: boolean;
  readonly children: ReactNode;
}) {
  if (!open || harnessControlPlaneUnavailable(error)) return null;
  return children;
}

export function HarnessesInstallButton({
  error,
  secondary,
  onClick,
}: {
  readonly error: string | null;
  readonly secondary: boolean;
  readonly onClick: () => void;
}) {
  const unavailable = harnessControlPlaneUnavailable(error);
  return (
    <Button
      type="button"
      variant={secondary ? 'secondary' : 'outline'}
      size="sm"
      data-ui="harnesses-toggle-install"
      disabled={unavailable}
      title={unavailable ? 'This host has no harness control plane' : undefined}
      onClick={onClick}
      className="gap-1.5"
    >
      <Plus size={14} aria-hidden="true" />
      <span>Add harness</span>
    </Button>
  );
}

export const HarnessesEmptyState = defineSurface('harnesses.empty', HarnessesEmptyStateView);

/** Empty-state copy and install action that match the host's control-plane availability. */
function HarnessesEmptyStateView({
  error,
  onOpenInstall,
}: {
  readonly error: string | null;
  readonly onOpenInstall: () => void;
}) {
  const controlPlaneUnavailable = harnessControlPlaneUnavailable(error);
  return (
    <EmptyState
      className="max-w-none"
      variant="sheet"
      icon={<SquaresFour size={18} aria-hidden="true" />}
      title={controlPlaneUnavailable ? 'Harness control plane unavailable' : 'No harnesses installed'}
      hint={
        controlPlaneUnavailable
          ? 'This host is read-only here, so harness installation is unavailable.'
          : 'Install a harness package or point at a directory that exports createAdapter().'
      }
      action={
        controlPlaneUnavailable ? undefined : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenInstall}
            className="min-h-9 gap-1.5 touch-or-compact:min-h-11"
          >
            <Plus size={14} aria-hidden="true" />
            <span>Install a harness</span>
          </Button>
        )
      }
    />
  );
}
