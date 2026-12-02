/**
 * `question` — the agent asks something and the answer is free-form or a choice.
 *
 * Answers are `{ type: 'answers', values }`, keyed by `question.id`: a string for
 * a single choice or free text, a `string[]` for a `multi` question. Everything
 * a person reads here — `header`, `prompt`, option `label`/`detail` — is
 * agent-supplied and rendered as text.
 *
 * A question can arrive with no `options` at all, which means free text; the card
 * must not invent a choice list in that case.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Label } from '@/components/ui/label.tsx';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { cn } from '@/lib/utils.ts';
import { canOffer } from './capabilities.ts';
import {
  AttentionFrame,
  CardLifecycleFooter,
  DecisionControls,
  type KindCardProps,
  SafeText,
  standardDecisions,
} from './card-shell.tsx';
import type { Question } from './contract.ts';

type QuestionValue = string | string[];

function initialValue(question: Question): QuestionValue {
  // A multi-choice starts empty (an empty array); everything else starts as an
  // unanswered empty string.
  return question.multi === true && question.options !== undefined ? [] : '';
}

function isAnswered(_question: Question, value: QuestionValue | undefined): boolean {
  if (value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  return value.trim() !== '';
}

export function QuestionCard({ request, gates, answer, busy }: KindCardProps) {
  const questions = request.questions ?? [];
  const [values, setValues] = useState<Record<string, QuestionValue>>(() => {
    const initial: Record<string, QuestionValue> = {};
    for (const question of questions) initial[question.id] = initialValue(question);
    return initial;
  });

  const setValue = (id: string, value: QuestionValue): void => {
    setValues((previous) => ({ ...previous, [id]: value }));
  };

  const complete =
    questions.length > 0 && questions.every((question) => isAnswered(question, values[question.id]));
  const canAnswer = canOffer(gates, 'answers');

  const submit = (): void => {
    if (!complete || !canAnswer) return;
    const encoded: Record<string, string | string[]> = {};
    for (const question of questions) {
      const value = values[question.id];
      if (value !== undefined) encoded[question.id] = value;
    }
    answer({ kind: 'answers', values: encoded });
  };

  return (
    <AttentionFrame request={request}>
      {questions.length === 0 ? (
        <p className="text-ui-sm text-muted-foreground">This question arrived with no prompts.</p>
      ) : (
        <div className="space-y-3">
          {questions.map((question) => {
            const value = values[question.id];
            return (
              <div key={question.id} className="space-y-1.5">
                {question.header === undefined ? null : (
                  <div data-untrusted="text" className="text-ui-xs font-medium text-muted-foreground">
                    {question.header}
                  </div>
                )}
                <SafeText className="text-foreground">{question.prompt}</SafeText>

                {question.options === undefined ? (
                  <Textarea
                    value={typeof value === 'string' ? value : ''}
                    onChange={(event) => setValue(question.id, event.target.value)}
                    placeholder="Type your answer"
                    aria-label={question.prompt}
                    disabled={busy || !canAnswer}
                  />
                ) : question.multi === true ? (
                  <div className="space-y-1.5">
                    {question.options.map((option) => {
                      const selected = Array.isArray(value) ? value.includes(option.id) : false;
                      return (
                        <Label
                          key={option.id}
                          className={cn(
                            'flex cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 font-normal transition-colors',
                            selected
                              ? 'border-ring bg-accent/60'
                              : 'border-border/70 bg-background/50 hover:bg-accent/35',
                          )}
                        >
                          <Checkbox
                            checked={selected}
                            disabled={busy || !canAnswer}
                            aria-label={option.label}
                            className="mt-0.5"
                            onCheckedChange={(checked) => {
                              const current = Array.isArray(value) ? value : [];
                              setValue(
                                question.id,
                                checked ? [...current, option.id] : current.filter((id) => id !== option.id),
                              );
                            }}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block text-ui-sm font-medium text-foreground">
                              {option.label}
                            </span>
                            {option.detail === undefined ? null : (
                              <SafeText className="text-ui-xs">{option.detail}</SafeText>
                            )}
                          </span>
                        </Label>
                      );
                    })}
                  </div>
                ) : (
                  <RadioGroup
                    value={typeof value === 'string' ? value : ''}
                    onValueChange={(next) => setValue(question.id, next)}
                    disabled={busy || !canAnswer}
                    className="gap-1.5"
                  >
                    {question.options.map((option) => {
                      const selected = value === option.id;
                      return (
                        <Label
                          key={option.id}
                          className={cn(
                            'flex cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 font-normal transition-colors',
                            selected
                              ? 'border-ring bg-accent/60'
                              : 'border-border/70 bg-background/50 hover:bg-accent/35',
                          )}
                        >
                          <RadioGroupItem value={option.id} aria-label={option.label} className="mt-0.5" />
                          <span className="min-w-0 flex-1">
                            <span className="block text-ui-sm font-medium text-foreground">
                              {option.label}
                            </span>
                            {option.detail === undefined ? null : (
                              <SafeText className="text-ui-xs">{option.detail}</SafeText>
                            )}
                          </span>
                        </Label>
                      );
                    })}
                  </RadioGroup>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        {canAnswer ? (
          <Button type="button" size="xs" disabled={busy || !complete} onClick={submit}>
            Send answer
          </Button>
        ) : (
          <p className="text-ui-2xs text-muted-foreground">
            This harness does not accept free-form answers, so they are not offered.
          </p>
        )}

        <DecisionControls
          request={request}
          gates={gates}
          answer={answer}
          busy={busy}
          specs={standardDecisions(request)}
        />
      </div>
      <CardLifecycleFooter request={request} now={Date.now()} />
    </AttentionFrame>
  );
}
