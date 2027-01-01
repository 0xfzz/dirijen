import { Button, defineSurface, Field, Input, Textarea, useToast } from '@dirijen/web-sdk/ui';
import { type FormEvent, useId, useRef, useState } from 'react';
import { usePolicyApi } from '../../hooks/app-context.tsx';
import { PolicyRulesSchema, parseJsonWith } from '../../lib/boundary-schemas.ts';
import { shouldShowFieldError, validateJsonInput, validateRequiredText } from '../../lib/form-validation.ts';
import { useAction } from '../../thread/controls/action.ts';
import { RefusalNotice } from '../../thread/controls/refusal.tsx';

export const PolicyAddRulesForm = defineSurface('settingsPane.policyAddRules', PolicyAddRulesFormView);

/** Add structured rules to the running policy (not persisted to a file). */
function PolicyAddRulesFormView() {
  const client = usePolicyApi();
  const toast = useToast();
  const baseId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const action = useAction();
  const [rulesText, setRulesText] = useState('');
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);

  const rawError = validateJsonInput(rulesText, 'array', 'Rules JSON array');
  const error = shouldShowFieldError(touched, attempted, rawError);

  const addRules = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (action.pending) return;
    setAttempted(true);
    if (rawError !== null) {
      inputRef.current?.focus();
      return;
    }
    const rules = parseJsonWith(rulesText, PolicyRulesSchema);
    if (rules === null) return;
    action.run(async () => {
      await client.addPolicy(rules);
      setRulesText('');
      setTouched(false);
      setAttempted(false);
      const msg = `${rules.length} rule${rules.length === 1 ? '' : 's'} added to the running policy.`;
      toast.push(msg, 'success');
      return msg;
    });
  };

  return (
    <form noValidate onSubmit={addRules} className="space-y-3 rounded-lg border border-border bg-card p-4">
      <Field
        label="Rules JSON array"
        htmlFor={`${baseId}-rules`}
        required
        hint="Actions: allow_once, allow_always, reject_once, reject_always, abort, defer. Most restrictive match wins. Added to the running policy only."
        error={error}
      >
        <Textarea
          ref={inputRef}
          id={`${baseId}-rules`}
          aria-label="Policy rules as JSON"
          variant="mono"
          value={rulesText}
          required
          onChange={(event) => setRulesText(event.target.value)}
          onBlur={() => setTouched(true)}
          rows={5}
          placeholder={'[ { "match": { "kind": "permission", "tool": "Bash" }, "action": "reject_always" } ]'}
          spellCheck={false}
          className="type-identifier"
        />
      </Field>
      <Button type="submit" size="sm" loading={action.pending}>
        Add rules
      </Button>
      <RefusalNotice refusal={action.refusal} />
    </form>
  );
}

export const PolicyLoadFileForm = defineSurface('settingsPane.policyLoad', PolicyLoadFileFormView);

/** Load a rules file that already lives on the server. */
function PolicyLoadFileFormView() {
  const client = usePolicyApi();
  const toast = useToast();
  const baseId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const action = useAction();
  const [file, setFile] = useState('');
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);

  const rawError = validateRequiredText(file, 'Policy file path');
  const error = shouldShowFieldError(touched, attempted, rawError);

  const loadFile = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (action.pending) return;
    setAttempted(true);
    if (rawError !== null) {
      inputRef.current?.focus();
      return;
    }
    const target = file.trim();
    action.run(async () => {
      await client.loadPolicy({ file: target });
      setFile('');
      setTouched(false);
      setAttempted(false);
      const msg = `Loaded rules from ${target}.`;
      toast.push(msg, 'success');
      return msg;
    });
  };

  return (
    <form noValidate onSubmit={loadFile} className="space-y-3 rounded-lg border border-border bg-card p-4">
      <Field label="Policy file path on server" htmlFor={`${baseId}-file`} required error={error}>
        <Input
          ref={inputRef}
          id={`${baseId}-file`}
          aria-label="Rules file path on the server"
          value={file}
          required
          placeholder="e.g. /etc/dirijen/policy.json"
          enterKeyHint="done"
          onChange={(event) => setFile(event.target.value)}
          onBlur={() => setTouched(true)}
          spellCheck={false}
          autoComplete="off"
        />
      </Field>
      <Button type="submit" size="sm" loading={action.pending}>
        Load file
      </Button>
      <RefusalNotice refusal={action.refusal} />
    </form>
  );
}
