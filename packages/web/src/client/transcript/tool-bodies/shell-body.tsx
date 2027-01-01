import { isMeaningfulToolValue, isRecord, type ToolFact } from '@dirijen/web-sdk';
import { CopyButton } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { isExitFact } from '../tool-descriptors.ts';
import { ToolInputBlock, ToolParametersDisclosure, ToolText } from './parts.tsx';

export interface ShellBodyProps {
  readonly command?: string | undefined;
  readonly cwd?: string | undefined;
  readonly input?: unknown;
  readonly output: string | undefined;
  readonly streaming: boolean;
  readonly facts: readonly ToolFact[];
  readonly error?: string | undefined;
}

const SHELL_PRIMARY_KEYS = new Set(['command', 'cmd', 'CommandLine', 'Command', 'cwd']);

function extraShellParams(input: unknown): Record<string, unknown> | undefined {
  if (!isRecord(input)) return undefined;
  const extras: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (SHELL_PRIMARY_KEYS.has(key) || value === undefined) continue;
    extras[key] = value;
  }
  return Object.keys(extras).length > 0 ? extras : undefined;
}

/** The call as a terminal shows it: the command, a hairline, what it printed. */
function Terminal({
  command,
  cwd,
  output,
  streaming,
  error,
}: Pick<ShellBodyProps, 'command' | 'cwd' | 'output' | 'streaming' | 'error'>) {
  const printed = output !== undefined && output !== '' ? output : undefined;
  const failure = error !== undefined && error !== '' ? error : undefined;
  if (command === undefined && printed === undefined && failure === undefined && !streaming) return null;
  return (
    <div className="min-w-0 overflow-hidden rounded-md border border-border bg-code">
      {command === undefined ? null : (
        <div className="flex items-start gap-1 pr-1 coarse:min-h-11">
          <pre
            data-no-swipe="true"
            className="max-h-40 min-w-0 flex-1 overflow-auto p-2.5 type-code whitespace-pre-wrap wrap-anywhere outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
          >
            {cwd !== undefined ? `# cwd: ${cwd}\n` : ''}
            {`$ ${command}`}
          </pre>
          <CopyButton text={command} label="Copy command" iconOnly className="mt-1 shrink-0 coarse:mt-2" />
        </div>
      )}
      {printed === undefined && !streaming ? null : (
        <div className={cn('flex items-start gap-1 pr-1', command !== undefined && 'border-t border-border')}>
          {printed === undefined ? (
            <p className="min-w-0 flex-1 p-2.5 type-caption text-muted-foreground">Waiting for output…</p>
          ) : (
            <>
              <ToolText
                bare
                text={printed}
                label="Copy output"
                maxLines={30}
                autoFollowTail
                streaming={streaming}
                maxHeightClass="max-h-72"
                className="min-w-0 flex-1 text-muted-foreground"
              />
              <CopyButton text={printed} label="Copy output" iconOnly className="mt-1 shrink-0" />
            </>
          )}
        </div>
      )}
      {failure === undefined ? null : (
        <div className="flex items-start gap-1 border-t border-destructive-border bg-destructive-soft pr-1">
          <pre
            data-no-swipe="true"
            className="max-h-72 min-w-0 flex-1 overflow-auto p-2.5 type-code whitespace-pre-wrap wrap-anywhere text-destructive"
          >
            {failure}
          </pre>
          <CopyButton text={failure} label="Copy error" iconOnly className="mt-1 shrink-0" />
        </div>
      )}
    </div>
  );
}

/** Shell call body: command block (or input fallback), streaming output, and facts. */
export function ShellBody({ command, cwd, input, output, streaming, facts, error }: ShellBodyProps) {
  const extraFacts = facts.filter((fact) => fact !== undefined && !isExitFact(fact));
  const extraParams = command !== undefined ? extraShellParams(input) : undefined;
  return (
    <div className="min-w-0 space-y-2.5" data-block="tool-body-shell">
      {command === undefined && isMeaningfulToolValue(input, { emptyArrayIsMeaningful: true }) ? (
        <ToolInputBlock value={input} label="Input" />
      ) : null}
      <Terminal command={command} cwd={cwd} output={output} streaming={streaming} error={error} />
      {extraFacts.length > 0 ? (
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-ui-xs text-muted-foreground">
          {extraFacts.map((fact) => (
            <div key={fact.label} className="flex items-center gap-1.5">
              <dt>{fact.label}</dt>
              <dd className="text-foreground">{fact.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {extraParams !== undefined ? <ToolParametersDisclosure value={extraParams} /> : null}
    </div>
  );
}
