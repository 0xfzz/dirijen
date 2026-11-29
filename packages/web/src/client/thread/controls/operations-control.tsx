import { Play, Stop } from '@phosphor-icons/react';
import { useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { useAction } from './action.ts';
import { availability, firstReason, idleAvailability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { NoteLine, RefusalNotice } from './refusal.tsx';

/**
 * The turn-less operations a session accepts: a shell command
 * (`capabilities.shell`) and stopping a background task (`capabilities.tasks`).
 *
 * Both are gated by `requireDeclared` in core — omitted is not the same as
 * true — and both need an idle session, so the section says which of the two
 * blockers applies. Neither is hidden when unavailable.
 */
export function OperationsControl({ client, session, adapter }: ControlProps) {
  const idle = idleAvailability(session.state);

  const shellGate = availability(adapter, 'shell');
  const shellBlock = firstReason(shellGate, idle);
  const shellAction = useAction();
  const [command, setCommand] = useState('');

  const tasksGate = availability(adapter, 'tasks');
  const tasksBlock = firstReason(tasksGate, idle);
  const taskAction = useAction();
  const [taskId, setTaskId] = useState('');

  const runShell = (): void => {
    shellAction.run(async () => {
      await client.shell(session.id, { command });
      setCommand('');
      return 'Shell command started — its output arrives as tool events.';
    });
  };

  const stopTask = (): void => {
    taskAction.run(async () => {
      await client.stopTask(session.id, taskId.trim());
      setTaskId('');
      return 'Stop requested for that task.';
    });
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span className="text-ui-sm font-medium text-foreground">Shell command</span>
        <div className="flex items-center gap-2">
          <Input
            aria-label="Shell command to run in the session"
            value={command}
            placeholder="e.g. pwd"
            onChange={(event) => setCommand(event.target.value)}
            disabled={shellBlock !== null || shellAction.pending}
            className="h-8 text-ui-sm max-compact:text-base"
          />
          <Button
            type="button"
            size="sm"
            onClick={runShell}
            disabled={shellBlock !== null || shellAction.pending || command.trim() === ''}
            title={shellBlock ?? undefined}
          >
            <Play size={14} aria-hidden="true" />
            Run
          </Button>
        </div>
        <DisabledReason reason={shellBlock} />
        <RefusalNotice refusal={shellAction.refusal} />
        <NoteLine note={shellAction.note} />
      </div>

      <div className="space-y-1.5">
        <span className="text-ui-sm font-medium text-foreground">Stop a background task</span>
        <div className="flex items-center gap-2">
          <Input
            aria-label="Background task id to stop"
            value={taskId}
            placeholder="task id"
            onChange={(event) => setTaskId(event.target.value)}
            disabled={tasksBlock !== null || taskAction.pending}
            className="h-8 text-ui-sm max-compact:text-base"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={stopTask}
            disabled={tasksBlock !== null || taskAction.pending || taskId.trim() === ''}
            title={tasksBlock ?? undefined}
          >
            <Stop size={14} aria-hidden="true" />
            Stop
          </Button>
        </div>
        <DisabledReason reason={tasksBlock} />
        <RefusalNotice refusal={taskAction.refusal} />
        <NoteLine note={taskAction.note} />
      </div>
    </div>
  );
}
