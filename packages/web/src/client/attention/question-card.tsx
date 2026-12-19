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

import { Badge, Button, Checkbox, Label, RadioGroup, RadioGroupItem, Textarea } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from 'react';
import { useFieldFocus } from '../lib/use-field-focus.ts';
import { canOffer } from './capabilities.ts';
import {
  AttentionActionFooter,
  AttentionFrame,
  CardLifecycleFooter,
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
  const cardId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const focusField = useFieldFocus(formRef);
  const [values, setValues] = useState<Record<string, QuestionValue>>(() => {
    const initial: Record<string, QuestionValue> = {};
    for (const question of questions) initial[question.id] = initialValue(question);
    return initial;
  });
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [attempted, setAttempted] = useState(false);

  const setValue = (id: string, value: QuestionValue): void => {
    setValues((previous) => ({ ...previous, [id]: value }));
  };

  const answeredCount = questions.filter((question) => isAnswered(question, values[question.id])).length;
  const complete = questions.length > 0 && answeredCount === questions.length;
  const canAnswer = canOffer(gates, 'answers');

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!canAnswer || busy || questions.length === 0) return;
    setAttempted(true);
    if (!complete) {
      const firstMissing = questions.find((question) => !isAnswered(question, values[question.id]));
      if (firstMissing !== undefined) {
        focusField(
          firstMissing.options !== undefined
            ? `${cardId}-${firstMissing.id}-control-opt-0`
            : `${cardId}-${firstMissing.id}-control`,
        );
      }
      return;
    }
    const encoded: Record<string, string | string[]> = {};
    for (const question of questions) {
      const value = values[question.id];
      if (value !== undefined) encoded[question.id] = value;
    }
    answer({ kind: 'answers', values: encoded });
  };

  return (
    <AttentionFrame request={request}>
      <form ref={formRef} noValidate onSubmit={handleSubmit} className="space-y-3">
        {questions.length > 1 ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-2xs text-muted-foreground">
              Complete all questions to send your answer.
            </span>
            <Badge
              variant={complete ? 'success-subtle' : 'outline'}
              size="sm"
              className="shrink-0 tabular-nums"
            >
              {answeredCount} of {questions.length} answered
            </Badge>
          </div>
        ) : null}

        {questions.length === 0 ? (
          <p className="text-ui-sm text-muted-foreground">This question arrived with no prompts.</p>
        ) : (
          <div className="divide-y divide-border/50">
            {questions.map((question, qIdx) => {
              const value = values[question.id];
              const answered = isAnswered(question, value);
              const showError = (attempted || touched[question.id] === true) && !answered;
              const promptId = `${cardId}-${question.id}-prompt`;
              const errorId = showError ? `${cardId}-${question.id}-error` : undefined;
              const controlId = `${cardId}-${question.id}-control`;

              return (
                <div key={question.id} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                  {question.header === undefined && questions.length <= 1 ? null : (
                    <div className="flex items-baseline gap-1.5 text-ui-xs font-medium text-muted-foreground">
                      {questions.length > 1 ? (
                        <span className="shrink-0 tabular-nums">{qIdx + 1}.</span>
                      ) : null}
                      {question.header === undefined ? null : (
                        <span data-untrusted="text" className="min-w-0 [overflow-wrap:anywhere]">
                          {question.header}
                        </span>
                      )}
                    </div>
                  )}
                  <SafeText id={promptId} className="text-foreground">
                    {question.prompt}
                  </SafeText>

                  {question.options === undefined ? (
                    <Textarea
                      id={controlId}
                      value={typeof value === 'string' ? value : ''}
                      required
                      aria-labelledby={promptId}
                      aria-describedby={errorId}
                      aria-invalid={showError ? true : undefined}
                      onChange={(event) => setValue(question.id, event.target.value)}
                      onBlur={() => setTouched((prev) => ({ ...prev, [question.id]: true }))}
                      onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
                        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                          event.preventDefault();
                          formRef.current?.requestSubmit();
                        }
                      }}
                      placeholder="Type your answer"
                      enterKeyHint="done"
                      disabled={busy || !canAnswer}
                    />
                  ) : question.multi === true ? (
                    <fieldset
                      aria-labelledby={promptId}
                      aria-describedby={errorId}
                      className="m-0 space-y-1.5 border-0 p-0"
                    >
                      {question.options.map((option, optIdx) => {
                        const selected = Array.isArray(value) ? value.includes(option.id) : false;
                        const optionId = `${controlId}-opt-${optIdx}`;
                        return (
                          <Label
                            key={option.id}
                            htmlFor={optionId}
                            className={cn(
                              'flex cursor-pointer gap-2.5 rounded-lg border px-2.5 py-2 font-normal transition-[color,background-color,border-color,transform] duration-(--duration-fast) coarse:active:scale-[0.995] coarse:min-h-11',
                              // The 16px control and the first text line (~17px) share a
                              // centre; no top margin — it lands on the inner input of
                              // the control's fixed-size wrapper and half-shifts it.
                              option.detail === undefined ? 'items-center' : 'items-start',
                              selected
                                ? 'border-foreground/25 bg-accent/65'
                                : 'border-control-border bg-control hover:border-control-border-hover hover:bg-control-hover',
                            )}
                          >
                            <Checkbox
                              id={optionId}
                              checked={selected}
                              disabled={busy || !canAnswer}
                              aria-invalid={showError ? true : undefined}
                              onCheckedChange={(checked) => {
                                const current = Array.isArray(value) ? value : [];
                                setValue(
                                  question.id,
                                  checked
                                    ? [...current, option.id]
                                    : current.filter((id) => id !== option.id),
                                );
                                setTouched((prev) => ({ ...prev, [question.id]: true }));
                              }}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block text-ui-sm font-medium text-foreground [overflow-wrap:anywhere]">
                                {option.label}
                              </span>
                              {option.detail === undefined ? null : (
                                <SafeText className="text-ui-xs [overflow-wrap:anywhere]">
                                  {option.detail}
                                </SafeText>
                              )}
                            </span>
                          </Label>
                        );
                      })}
                    </fieldset>
                  ) : (
                    <RadioGroup
                      aria-labelledby={promptId}
                      aria-describedby={errorId}
                      value={typeof value === 'string' ? value : ''}
                      onValueChange={(next) => {
                        setValue(question.id, next);
                        setTouched((prev) => ({ ...prev, [question.id]: true }));
                      }}
                      disabled={busy || !canAnswer}
                      className="gap-1.5"
                    >
                      {question.options.map((option, optIdx) => {
                        const selected = value === option.id;
                        const optionId = `${controlId}-opt-${optIdx}`;
                        return (
                          <Label
                            key={option.id}
                            htmlFor={optionId}
                            className={cn(
                              'flex cursor-pointer gap-2.5 rounded-lg border px-2.5 py-2 font-normal transition-[color,background-color,border-color,transform] duration-(--duration-fast) coarse:active:scale-[0.995] coarse:min-h-11',
                              // The 16px control and the first text line (~17px) share a
                              // centre; no top margin — it lands on the inner input of
                              // the control's fixed-size wrapper and half-shifts it.
                              option.detail === undefined ? 'items-center' : 'items-start',
                              selected
                                ? 'border-foreground/25 bg-accent/65'
                                : 'border-control-border bg-control hover:border-control-border-hover hover:bg-control-hover',
                            )}
                          >
                            <RadioGroupItem
                              id={optionId}
                              value={option.id}
                              aria-invalid={showError ? true : undefined}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block text-ui-sm font-medium text-foreground [overflow-wrap:anywhere]">
                                {option.label}
                              </span>
                              {option.detail === undefined ? null : (
                                <SafeText className="text-ui-xs [overflow-wrap:anywhere]">
                                  {option.detail}
                                </SafeText>
                              )}
                            </span>
                          </Label>
                        );
                      })}
                    </RadioGroup>
                  )}

                  {showError ? (
                    <p id={errorId} role="alert" className="text-ui-xs text-destructive">
                      {question.options === undefined
                        ? 'Please enter an answer.'
                        : question.multi === true
                          ? 'Select at least one option.'
                          : 'Select an option.'}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        <AttentionActionFooter
          request={request}
          gates={gates}
          answer={answer}
          busy={busy}
          specs={standardDecisions(request)}
          leading={
            canAnswer ? (
              <Button
                type="submit"
                size="sm"
                disabled={busy || questions.length === 0}
                className="touch-or-compact:min-h-10"
              >
                Send answer
              </Button>
            ) : (
              <p className="text-ui-xs text-muted-foreground">
                This harness does not accept question answers, so they are not offered.
              </p>
            )
          }
        />
      </form>
      <CardLifecycleFooter request={request} now={Date.now()} />
    </AttentionFrame>
  );
}
