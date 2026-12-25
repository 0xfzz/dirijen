import { WarningCircle } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { Alert, AlertDescription } from './ui/alert.tsx';

export interface WorkbenchAlertProps {
  readonly message: string | null | undefined;
  readonly action?: ReactNode | undefined;
  readonly tone?: 'destructive' | 'default' | undefined;
  readonly className?: string | undefined;
}

/** One prioritized, compact alert region between the meta bar and the stage. */
export function WorkbenchAlert({ message, action, tone = 'destructive', className }: WorkbenchAlertProps) {
  if (message === null || message === undefined || message === '') return null;
  return (
    <div data-slot="workbench-alert" className={cn('shrink-0 px-2 pt-2', className)}>
      <Alert
        variant={tone}
        role={tone === 'destructive' ? 'alert' : 'status'}
        size="compact"
        action={action}
      >
        <WarningCircle size={16} aria-hidden="true" />
        <AlertDescription className="break-words">{message}</AlertDescription>
      </Alert>
    </div>
  );
}
