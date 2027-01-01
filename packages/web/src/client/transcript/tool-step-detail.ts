/** Phone step rows: the outcome of a passing test run, from the runner's own counts. */
const TEST_COMMAND = /\b(test|tests|vitest|jest|pytest|bun test)\b/i;

export function testRunStepDetail(
  command: string | undefined,
  output: string | undefined,
): string | undefined {
  if (command === undefined || output === undefined || !TEST_COMMAND.test(command)) return undefined;
  const passed = /(\d+)\s+pass\b/i.exec(output)?.[1];
  if (passed === undefined) return undefined;
  const failed = /(\d+)\s+fail\b/i.exec(output)?.[1] ?? '0';
  return `tests · ${passed}/${Number(passed) + Number(failed)} passed`;
}

/** Touch rows name the step by what happened, as the design's "Edited file" and "Ran command". */
export const STEP_ACTION_BY_OPERATION: Partial<Record<string, string>> = {
  edit: 'Edited file',
  write: 'Wrote file',
  delete: 'Deleted file',
  move: 'Moved file',
  shell: 'Ran command',
};
