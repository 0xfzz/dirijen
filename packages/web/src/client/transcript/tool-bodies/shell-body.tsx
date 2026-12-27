import { isMeaningfulToolValue, isRecord, type ToolFact } from '@dirijen/web-sdk';
import { CopyButton } from '@dirijen/web-sdk/ui';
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

/** Shell call body: command block (or input fallback), streaming output, and facts. */
export function ShellBody({ command, cwd, input, output, streaming, facts, error }: ShellBodyProps) {
  const extraFacts = facts.filter((fact) => fact !== undefined && !isExitFact(fact));
  const extraParams = command !== undefined ? extraShellParams(input) : undefined;
  return (
    <div className="min-w-0 space-y-2.5" data-block="tool-body-shell">
      {command !== undefined ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="type-overline text-muted-foreground">Command</span>
            <CopyButton text={command} label="Copy command" />
          </div>
          <pre
            data-no-swipe="true"
            className="overflow-auto rounded-md border border-border bg-code p-2.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/40 type-code whitespace-pre-wrap wrap-anywhere"
          >
            {cwd !== undefined ? `# cwd: ${cwd}\n` : ''}
            {`$ ${command}`}
          </pre>
        </div>
      ) : isMeaningfulToolValue(input, { emptyArrayIsMeaningful: true }) ? (
        <ToolInputBlock value={input} label="Input" />
      ) : null}
      {output !== undefined && output !== '' ? (
        <ToolText
          text={output}
          label="Output"
          maxLines={30}
          autoFollowTail
          streaming={streaming}
          maxHeightClass="max-h-72"
        />
      ) : streaming ? (
        <div className="rounded-md border border-border bg-code p-2.5 text-ui-xs text-muted-foreground">
          Waiting for output…
        </div>
      ) : null}
      {error !== undefined && error !== '' ? (
        <div className="min-w-0 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="type-overline text-destructive">Error</span>
            <CopyButton text={error} label="Copy error" />
          </div>
          <pre
            data-no-swipe="true"
            className="overflow-auto rounded-md border border-destructive-border bg-destructive-soft p-2.5 type-code whitespace-pre-wrap wrap-anywhere text-destructive"
          >
            {error}
          </pre>
        </div>
      ) : null}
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
