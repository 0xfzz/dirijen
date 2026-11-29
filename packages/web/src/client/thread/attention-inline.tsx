import { createContext, useContext, useState, type ReactNode } from 'react';
import type {
  Acceptance,
  AttentionAnswerBody,
  AttentionRequest,
  Block,
} from '../../shared/api.ts';
import { CircleNotch, Warning } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { describeError } from '../hooks/errors.ts';

type AttentionBlock = Extract<Block, { type: 'attention' }>;

/**
 * The capability the inline card needs, supplied by the shell: look up the live
 * request (which carries the `generation` a stale answer is rejected against)
 * and submit an answer.
 *
 * The transcript block itself only has `requestId`, so without this the card
 * could not answer safely. Exposed as a slot so W4 can grow the card set without
 * the shell changing.
 */
export interface AttentionSlot {
  lookup: (requestId: string) => AttentionRequest | undefined;
  answer: (requestId: string, body: AttentionAnswerBody) => Promise<Acceptance>;
}

const AttentionSlotContext = createContext<AttentionSlot | null>(null);

export function AttentionSlotProvider({ slot, children }: { slot: AttentionSlot; children: ReactNode }) {
  return <AttentionSlotContext.Provider value={slot}>{children}</AttentionSlotContext.Provider>;
}

function useAttentionSlot(): AttentionSlot | null {
  return useContext(AttentionSlotContext);
}

const KIND_LABEL: Record<AttentionBlock['kind'], string> = {
  permission: 'Permission',
  question: 'Question',
  form: 'Form',
  plan: 'Plan',
  auth: 'Sign-in',
  trust: 'Trust',
  limit: 'Limit',
};

function outcomeLabel(outcome: AttentionBlock['outcome']): string {
  if (outcome === undefined) return '';
  switch (outcome.type) {
    case 'selected':
      return 'answered';
    case 'answers':
    case 'submitted':
      return 'answered';
    case 'approved':
      return 'approved';
    case 'rejected':
      return 'declined';
    case 'cancelled':
      return 'cancelled';
    case 'timed_out':
      return 'timed out';
    case 'deferred':
      return 'deferred';
  }
}

/**
 * A MINIMAL inline attention card: title, detail, options, and — when the
 * request is a free-text question — a single answer field. W4 replaces this one
 * file with the full per-kind card set (permission, question, plan, trust,
 * form), so it deliberately keeps the shell (a bordered card in the thread) and
 * nothing else.
 */
export function AttentionInline({ block }: { block: AttentionBlock }) {
  const slot = useAttentionSlot();
  const request = slot?.lookup(block.requestId);
  const [freeText, setFreeText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const settled = block.outcome !== undefined;
  const options = block.options ?? [];
  const question = (block.questions ?? [])[0];
  const canAnswer = slot !== null && !settled && request !== undefined;

  const submit = async (body: AttentionAnswerBody): Promise<void> => {
    if (slot === null) return;
    setBusy(true);
    setResult(null);
    try {
      const acceptance = await slot.answer(block.requestId, body);
      setResult(acceptance);
    } catch (caught) {
      setResult(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-block="attention"
      data-kind={block.kind}
      className="rounded-lg border border-warning/50 bg-status-warning-soft p-3"
    >
      <div className="flex items-center gap-2">
        <Warning size={15} aria-hidden="true" className="shrink-0" />
        <span className="text-ui-lg font-medium">{block.title}</span>
        <Badge variant="warning-subtle" className="shrink-0">
          {KIND_LABEL[block.kind]}
        </Badge>
        {busy ? <CircleNotch size={13} className="animate-spin" aria-hidden="true" /> : null}
      </div>

      {block.detail === undefined ? null : (
        <div className="mt-2 text-ui-sm whitespace-pre-wrap break-words text-muted-foreground [overflow-wrap:anywhere]">
          {block.detail}
        </div>
      )}

      {settled ? (
        <div className="mt-2 text-ui-sm text-muted-foreground">
          {outcomeLabel(block.outcome)}
          {block.outcome?.type === 'selected' ? `: ${block.outcome.optionId}` : ''}
        </div>
      ) : request === undefined ? (
        <div className="mt-2 text-ui-sm text-muted-foreground">
          This request is no longer pending.
        </div>
      ) : (
        <>
          {options.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {options.map((option) => (
                <Button
                  key={option.id}
                  type="button"
                  size="sm"
                  variant={option.severity === 'dangerous' ? 'destructive' : 'default'}
                  disabled={!canAnswer || busy}
                  title={option.detail}
                  onClick={() => {
                    void submit({ optionId: option.id, generation: request.generation });
                  }}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          ) : null}

          {options.length === 0 && question !== undefined ? (
            <div className="mt-3 space-y-2">
              <div className="text-ui-sm">{question.prompt}</div>
              {question.options === undefined ? (
                <Textarea
                  value={freeText}
                  onChange={(event) => setFreeText(event.target.value)}
                  placeholder="Type your answer"
                  disabled={!canAnswer || busy}
                />
              ) : null}
              <Button
                type="button"
                size="sm"
                disabled={!canAnswer || busy || (question.options === undefined && freeText.trim() === '')}
                onClick={() => {
                  const values =
                    question.options === undefined
                      ? { [question.id]: freeText }
                      : { [question.id]: freeText };
                  void submit({ type: 'answers', values, generation: request.generation });
                }}
              >
                Answer
              </Button>
            </div>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canAnswer || busy}
              onClick={() => {
                void submit({ type: 'rejected', generation: request.generation });
              }}
            >
              Decline
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!canAnswer || busy}
              onClick={() => {
                void submit({ type: 'cancelled', generation: request.generation });
              }}
            >
              Cancel turn
            </Button>
            {request.canDefer ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!canAnswer || busy}
                onClick={() => {
                  void submit({ type: 'deferred', generation: request.generation });
                }}
              >
                Decide later
              </Button>
            ) : null}
          </div>
        </>
      )}

      {result === null ? null : (
        <div className="mt-2 font-mono text-ui-2xs text-muted-foreground">{result}</div>
      )}
    </div>
  );
}
