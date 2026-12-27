/**
 * Handoff plan bar shown above the composer whenever delegation mentions exist.
 * Summarizes targets, surfaces advisory preflight issues, and previews the
 * canonical `<dirijen_coordination_mentions>` block injected on send.
 */

import {
  type AgentSpawnOptions,
  coordinationMentionTemplateEntryOfReference,
  findReferenceTokenIndex,
  type PromptReference,
  renderCoordinationMentionBlock,
} from '@dirijen/web-sdk';
import { Alert, AlertDescription, Badge, Button, Overridable } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { WarningCircle } from '@phosphor-icons/react';
import { useMemo } from 'react';
import { type CoordinationTargetIssue, hasBlockingCoordinationIssue } from '../lib/preflight.ts';

export interface DelegationBarProps {
  readonly references: readonly PromptReference[];
  readonly issues: readonly CoordinationTargetIssue[];
  readonly promptText?: string | undefined;
  readonly onUpdateReference: (id: string, updater: (reference: PromptReference) => PromptReference) => void;
  readonly onRemoveReference: (id: string) => void;
  readonly onOpenCatalog?: (() => void) | undefined;
}

export function DelegationBar({
  references,
  issues,
  promptText,
  onUpdateReference,
  onRemoveReference,
  onOpenCatalog,
}: DelegationBarProps) {
  const targets = useMemo(
    () => references.filter((ref) => ref.kind === 'agent-session' || ref.kind === 'agent-profile'),
    [references],
  );
  const mentions = useMemo(
    () =>
      references.filter(
        (ref) =>
          ref.kind === 'agent-session' ||
          ref.kind === 'agent-profile' ||
          ref.kind === 'plugin' ||
          ref.kind === 'recipe',
      ),
    [references],
  );
  if (mentions.length === 0) return null;
  const hasInlineMention =
    promptText !== undefined && mentions.some((ref) => findReferenceTokenIndex(promptText, ref.token) >= 0);
  if (issues.length === 0 && hasInlineMention && mentions.length === targets.length) return null;

  const blocking = hasBlockingCoordinationIssue(issues);
  const preview =
    targets.length > 0
      ? renderCoordinationMentionBlock(
          targets
            .map((ref) => coordinationMentionTemplateEntryOfReference(ref))
            .filter((entry): entry is NonNullable<typeof entry> => entry !== null),
        )
      : '';
  const summary = mentions
    .slice(0, 2)
    .map((ref) => {
      if (ref.kind === 'agent-profile') {
        const options = ref.agentOptions as AgentSpawnOptions | undefined;
        const workspace = options?.workspaceMode ?? 'shared';
        return `Spawn “${ref.name}” (${workspace})`;
      }
      if (ref.kind === 'plugin') {
        const scope = ref.data?.['scope'] === 'session' ? 'pinned' : 'turn';
        const mode = ref.data?.['mode'] === 'read-only' ? 'read-only' : 'read-write';
        return `Plugin “${ref.name}” (${scope}, ${mode})`;
      }
      if (ref.kind === 'recipe') return `Recipe “${ref.name}”`;
      return `Attach “${ref.name}”`;
    })
    .join(' · ');
  const overflow = mentions.length > 2 ? ` +${mentions.length - 2} more` : '';

  return (
    <Overridable
      id="composer.delegation.bar"
      props={{ references: mentions, issues, preview }}
      fallback={() => (
        <div
          data-ui="composer-delegation-bar"
          data-blocking={blocking ? 'true' : 'false'}
          aria-live="polite"
          className={cn(
            'border-b border-border-subtle px-3.5 py-1.5 text-ui-xs',
            blocking ? 'bg-destructive-soft' : 'bg-muted/20',
          )}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <Badge variant="secondary" size="sm" className="shrink-0">
              {targets.length > 0 ? 'Handoff' : 'Mentions'}
            </Badge>
            <span className="min-w-0 truncate text-muted-foreground" title={summary}>
              {summary}
              {overflow}
            </span>
          </div>

          {issues.length > 0 ? (
            <div className="mt-1.5 space-y-1" data-ui="composer-delegation-issues">
              {issues.map((issue) => (
                <Alert
                  key={`${issue.referenceId}:${issue.code}:${issue.message}`}
                  variant={issue.severity === 'blocking' ? 'destructive' : 'warning'}
                  className="px-2.5 py-1.5 text-ui-xs"
                >
                  <WarningCircle size={13} aria-hidden="true" />
                  <AlertDescription className="flex flex-wrap items-center gap-2 text-ui-xs">
                    <span>{issue.message}</span>
                    {issue.fix === 'ack-frontier' ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="h-6 px-2"
                        onClick={() =>
                          onUpdateReference(issue.referenceId, (ref) => ({
                            ...ref,
                            agentOptions: {
                              ...((ref.agentOptions ?? {}) as AgentSpawnOptions),
                              maxCostTier: 'frontier',
                            },
                          }))
                        }
                      >
                        Allow frontier
                      </Button>
                    ) : null}
                    {issue.fix === 'open-catalog' && onOpenCatalog !== undefined ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="h-6 px-2"
                        onClick={onOpenCatalog}
                      >
                        Open catalog
                      </Button>
                    ) : null}
                    {issue.fix === 'remove' ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="h-6 px-2"
                        onClick={() => onRemoveReference(issue.referenceId)}
                      >
                        Remove
                      </Button>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ))}
            </div>
          ) : null}
        </div>
      )}
    />
  );
}
