/**
 * Phone-only step row for a settled tool call. Lives in its own module so the
 * eager bundle carries only the one-line switch in `tool-call-block.tsx`. The
 * card shell arrives as a prop, which keeps this module free of an import cycle.
 */
import type { ReactNode } from 'react';
import { DiffStats } from './code-highlight.tsx';
import type { ToolCardShell } from './tool-call-block.tsx';
import type { CanonicalToolModel, ToolCallBlock } from './tool-presenter.ts';
import { STEP_ACTION_BY_OPERATION, testRunStepDetail } from './tool-step-detail.ts';

export default function ToolStepView({
  block,
  model,
  icon,
  Shell,
  live,
  autoOpenFailed,
}: {
  readonly block: ToolCallBlock;
  readonly model: CanonicalToolModel;
  readonly icon: ReactNode;
  readonly Shell: typeof ToolCardShell;
  readonly live: boolean | undefined;
  readonly autoOpenFailed: boolean | undefined;
}) {
  const Body = model.presenter.body;
  const firstChangePath = model.changes[0]?.path;
  const singleChangeTarget =
    model.hasChanges && model.changes.length === 1 && firstChangePath !== undefined
      ? (firstChangePath.split('/').pop() ?? firstChangePath)
      : undefined;
  const testDetail = model.operation === 'shell' ? testRunStepDetail(model.target, model.output) : undefined;
  return (
    <Shell
      block={block}
      operation={model.operation}
      action={STEP_ACTION_BY_OPERATION[model.operation] ?? model.action}
      target={singleChangeTarget ?? testDetail ?? model.target}
      targetTitle={model.hasChanges ? firstChangePath : model.targetTitle}
      targetIsText={testDetail !== undefined}
      icon={icon}
      metrics={<DiffStats added={model.stats.added} removed={model.stats.removed} />}
      hasBody={model.hasBody}
      showAsCard={false}
      dataFileTool={model.hasChanges ? model.changes[0]?.change : undefined}
      live={live}
      autoOpenFailed={autoOpenFailed}
    >
      <Body {...model.bodyProps} />
    </Shell>
  );
}
