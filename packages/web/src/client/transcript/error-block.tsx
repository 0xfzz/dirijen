import type { Block } from '@dirijen/web-sdk';
import { Badge, CopyButton, LiveAppear } from '@dirijen/web-sdk/ui';
import { WarningCircle } from '@phosphor-icons/react';

type ErrorBlock = Extract<Block, { type: 'error' }>;

/**
 * A turn that stopped with an error. Shows only what the core reported (message,
 * code, failure class); no recovery actions the backend does not provide.
 */
export function ErrorBlockView({
  block,
  sessionId,
  live = false,
  appearKey,
}: {
  block: ErrorBlock;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  const copyText = [
    block.message,
    block.code !== undefined ? `Code: ${block.code}` : null,
    block.failureClass !== undefined ? `Class: ${block.failureClass}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join('\n');
  const resolvedAppearKey =
    appearKey ?? `${sessionId ?? ''}:error:${block.code ?? ''}:${block.message.slice(0, 64)}`;

  return (
    <LiveAppear live={live} appearKey={resolvedAppearKey} className="min-w-0">
      <section
        data-block="error"
        role="alert"
        className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card px-4 py-3"
      >
        <WarningCircle size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-ui-sm font-semibold text-warning">Turn failed — the agent stopped</h3>
            {block.code === undefined ? null : (
              <Badge variant="outline" size="sm" className="shrink-0" mono>
                {block.code}
              </Badge>
            )}
          </div>
          <p className="type-caption whitespace-pre-wrap break-words text-muted-foreground">
            {block.message}
          </p>
          {block.failureClass === undefined ? null : (
            <div className="type-identifier text-muted-foreground">{block.failureClass}</div>
          )}
        </div>
        <CopyButton
          text={copyText}
          label="Copy error details"
          className="shrink-0 touch-or-compact:min-h-9"
        />
      </section>
    </LiveAppear>
  );
}
