/**
 * Running the approved setup commands in a new worktree.
 */
import { runShellCommand, type ShellCommandResult } from '@dirijen/platform';
import { CoordError } from '../../types.ts';

export type SetupRunner = (
  command: string,
  options: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly timeoutMs: number;
  },
) => Promise<ShellCommandResult>;

export async function runSetup(
  commands: readonly string[],
  options: Parameters<SetupRunner>[1],
  run: SetupRunner = runShellCommand,
): Promise<void> {
  for (const command of commands) {
    const result = await run(command, options);
    if (result.exitCode === 0 && !result.timedOut) continue;
    const status = result.timedOut ? `timed out after ${options.timeoutMs}ms` : `exit ${result.exitCode}`;
    throw new CoordError(
      'WORKTREE_UNAVAILABLE',
      `worktree setup command failed (${status}): ${command}\n${result.output.trim()}`,
    );
  }
}
