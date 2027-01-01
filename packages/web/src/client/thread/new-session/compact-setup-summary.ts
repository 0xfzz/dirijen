import { shortHarnessName } from '../../lib/adapter-meta-registry.ts';
import { resolveHarnessMeta } from '../../lib/harness-meta.tsx';
import type { useOnboardingTarget } from './use-onboarding-target.ts';

/** Approval-mode choices for the compact setup sheet (16.1). */
export interface ApprovalControl {
  readonly label: string;
  readonly choices: readonly { readonly id: string; readonly name?: string | undefined }[];
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}

export interface CompactSetupSummaryInput {
  readonly target: ReturnType<typeof useOnboardingTarget>;
}

/** Harness summary for the compact onboarding setup card. */
export interface HarnessSummary {
  readonly id: string;
  readonly label: string;
}

export interface CompactSetupSummary {
  readonly harness: HarnessSummary | undefined;
  readonly approvalControl: ApprovalControl | undefined;
}

/** Derives the compact home and setup-sheet summaries from the onboarding target. */
export function buildCompactSetupSummary({ target }: CompactSetupSummaryInput): CompactSetupSummary {
  // The setup row names the harness by its short label.
  const harnessShortName =
    target.adapterId === '' ? '' : shortHarnessName(resolveHarnessMeta(target.adapterId).label);
  const approvalControl: ApprovalControl | undefined =
    target.usesFreeMode || target.modes.length === 0
      ? undefined
      : {
          label: 'Approval mode',
          choices: target.modes,
          selectedId: target.mode,
          onSelect: target.setMode,
        };
  const harness: HarnessSummary | undefined =
    target.adapterId === '' ? undefined : { id: target.adapterId, label: harnessShortName };
  return { harness, approvalControl };
}
