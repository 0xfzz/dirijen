import type { SessionApi } from '@dirijen/web-sdk/client';
import { Button, defineSurface, Input, Label } from '@dirijen/web-sdk/ui';
import { type FormEvent, useId, useRef, useState } from 'react';
import { validateRequiredText } from '../../lib/form-validation.ts';
import { useAction } from './action.ts';
import { availability, firstReason, idleAvailability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { DisabledReason } from './control-section.tsx';
import { NoteLine, RefusalNotice } from './refusal.tsx';

export const OperationsControl = defineSurface('session.operations', OperationsControlView);

/**
 * The turn-less operations a session accepts: a shell command
 * (`capabilities.shell`) and stopping a background task (`capabilities.tasks`).
 *
 * Both are gated by `requireDeclared` in core — omitted is not the same as
 * true — and both need an idle session, so the section says which of the two
 * blockers applies. Neither is hidden when unavailable.
 */
function OperationsControlView({
  client,
  session,
  adapter,
}: ControlProps<Pick<SessionApi, 'shell' | 'stopTask'>>) {
  const idle = idleAvailability(session.state);
  const baseId = useId();
  const shellInputRef = useRef<HTMLInputElement>(null);
  const taskInputRef = useRef<HTMLInputElement>(null);

  const shellGate = availability(adapter, 'shell');
  const shellBlock = firstReason(shellGate, idle);
  const shellAction = useAction();
  const [command, setCommand] = useState('');
  const [shellAttempted, setShellAttempted] = useState(false);

  const tasksGate = availability(adapter, 'tasks');
  const tasksBlock = firstReason(tasksGate, idle);
  const taskAction = useAction();
  const [taskId, setTaskId] = useState('');
  const [taskAttempted, setTaskAttempted] = useState(false);

  const shellError = shellAttempted ? validateRequiredText(command, 'Shell command') : null;
  const taskError = taskAttempted ? validateRequiredText(taskId, 'Task id') : null;

  const runShell = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (shellBlock !== null || shellAction.pending) return;
    setShellAttempted(true);
    if (command.trim() === '') {
      shellInputRef.current?.focus();
      return;
    }
    shellAction.run(async () => {
      await client.shell(session.id, { command });
      setCommand('');
      setShellAttempted(false);
      return 'Shell command started — its output arrives as tool events.';
    });
  };

  const stopTask = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (tasksBlock !== null || taskAction.pending) return;
    setTaskAttempted(true);
    if (taskId.trim() === '') {
      taskInputRef.current?.focus();
      return;
    }
    taskAction.run(async () => {
      await client.stopTask(session.id, taskId.trim());
      setTaskId('');
      setTaskAttempted(false);
      return 'Stop requested for that task.';
    });
  };

  return (
    <div className="space-y-3">
      <form noValidate onSubmit={runShell} className="space-y-1.5">
        <Label htmlFor={`${baseId}-shell`} className="block text-ui-sm font-medium text-foreground">
          Shell command
        </Label>
        <div className="flex items-center gap-2">
          <Input
            ref={shellInputRef}
            id={`${baseId}-shell`}
            aria-label="Shell command to run in the session"
            aria-invalid={shellError !== null ? true : undefined}
            aria-describedby={shellError !== null ? `${baseId}-shell-error` : undefined}
            value={command}
            placeholder="e.g. pwd"
            enterKeyHint="go"
            onChange={(event) => {
              setCommand(event.target.value);
              if (shellAttempted) setShellAttempted(false);
            }}
            disabled={shellBlock !== null || shellAction.pending}
            className="h-8 compact:text-ui-sm touch-or-compact:text-ui-xl"
          />
          <Button
            type="submit"
            size="sm"
            loading={shellAction.pending}
            disabled={shellBlock !== null}
            title={shellBlock ?? undefined}
          >
            Run
          </Button>
        </div>
        {shellError === null ? null : (
          <p id={`${baseId}-shell-error`} role="alert" className="text-ui-xs text-destructive">
            {shellError}
          </p>
        )}
        <DisabledReason reason={shellBlock} />
        <RefusalNotice refusal={shellAction.refusal} />
        <NoteLine note={shellAction.note} />
      </form>

      <form noValidate onSubmit={stopTask} className="space-y-1.5">
        <Label htmlFor={`${baseId}-task`} className="block text-ui-sm font-medium text-foreground">
          Stop a background task
        </Label>
        <div className="flex items-center gap-2">
          <Input
            ref={taskInputRef}
            id={`${baseId}-task`}
            aria-label="Background task id to stop"
            aria-invalid={taskError !== null ? true : undefined}
            aria-describedby={taskError !== null ? `${baseId}-task-error` : undefined}
            value={taskId}
            placeholder="task id"
            enterKeyHint="done"
            onChange={(event) => {
              setTaskId(event.target.value);
              if (taskAttempted) setTaskAttempted(false);
            }}
            disabled={tasksBlock !== null || taskAction.pending}
            className="h-8 compact:text-ui-sm touch-or-compact:text-ui-xl"
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            loading={taskAction.pending}
            disabled={tasksBlock !== null}
            title={tasksBlock ?? undefined}
          >
            Stop
          </Button>
        </div>
        {taskError === null ? null : (
          <p id={`${baseId}-task-error`} role="alert" className="text-ui-xs text-destructive">
            {taskError}
          </p>
        )}
        <DisabledReason reason={tasksBlock} />
        <RefusalNotice refusal={taskAction.refusal} />
        <NoteLine note={taskAction.note} />
      </form>
    </div>
  );
}
