/**
 * `--trust-local-code` for `.dirijen/worktree.json`: pin the config of the
 * repository the host was started from, and show the operator what that allows.
 */
import { approveWorktreeConfig } from '@dirijen/coordination';
import type { ApprovalPins } from '@dirijen/platform';
import { errorMessage } from '@dirijen/protocol';

export async function approveStartupWorktreeConfig(
  cwd: string,
  approvals: ApprovalPins,
  report: (level: 'info' | 'warn', message: string) => void,
): Promise<void> {
  try {
    const approved = await approveWorktreeConfig(cwd, approvals);
    if (approved !== null) report('info', approved);
  } catch (error) {
    report('warn', `worktree config not approved: ${errorMessage(error)}`);
  }
}
