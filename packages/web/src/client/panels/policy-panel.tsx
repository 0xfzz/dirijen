import type { PolicyExplainResponse, PolicyIntent } from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  Field,
  Input,
  Select,
  SelectItem,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  useToast,
} from '@dirijen/web-sdk/ui';
import { type FormEvent, useId, useRef, useState } from 'react';
import { usePolicyApi } from '../hooks/app-context.tsx';
import { shouldShowFieldError, validateJsonInput, validateRequiredText } from '../lib/form-validation.ts';
import { useAction } from '../thread/controls/action.ts';
import { RefusalNotice } from '../thread/controls/refusal.tsx';

/**
 * Core's `AttentionKind` vocabulary, as a UI list.
 *
 * Typed against `PolicyIntent['kind']`, so an added or renamed kind fails the
 * build here instead of becoming a dropdown that silently omits it.
 */
const KINDS: ReadonlyArray<NonNullable<PolicyIntent['kind']>> = [
  'permission',
  'question',
  'form',
  'plan',
  'auth',
  'trust',
  'limit',
];

/**
 * The policy surface: explain a decision, add rules, or load a rules file.
 *
 * Tabbed so each operation stays focused and readable without stacking three
 * forms into a narrow inspector column.
 */
export function PolicyPanel({ sessionId }: { sessionId?: string | undefined }) {
  const client = usePolicyApi();
  const toast = useToast();
  const baseId = useId();
  const rulesInputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [kind, setKind] = useState<'' | NonNullable<PolicyIntent['kind']>>('');
  const [tool, setTool] = useState('');
  const [command, setCommand] = useState('');
  const [path, setPath] = useState('');
  const [agent, setAgent] = useState('');

  const explainAction = useAction();
  const [decision, setDecision] = useState<PolicyExplainResponse | undefined>(undefined);

  const addAction = useAction();
  const [rulesText, setRulesText] = useState('');
  const [rulesTouched, setRulesTouched] = useState(false);
  const [rulesAttempted, setRulesAttempted] = useState(false);

  const loadAction = useAction();
  const [file, setFile] = useState('');
  const [fileTouched, setFileTouched] = useState(false);
  const [fileAttempted, setFileAttempted] = useState(false);

  const rawRulesError = validateJsonInput(rulesText, 'array', 'Rules JSON array');
  const rulesError = shouldShowFieldError(rulesTouched, rulesAttempted, rawRulesError);

  const rawFileError = validateRequiredText(file, 'Policy file path');
  const fileError = shouldShowFieldError(fileTouched, fileAttempted, rawFileError);

  const explain = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (explainAction.pending) return;
    setDecision(undefined);
    explainAction.run(async () => {
      const intent: PolicyIntent = {
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(kind === '' ? {} : { kind }),
        ...(agent.trim() === '' ? {} : { agent: agent.trim() }),
        ...(tool.trim() === '' ? {} : { tool: tool.trim() }),
        ...(command.trim() === '' ? {} : { command: command.trim() }),
        ...(path.trim() === '' ? {} : { path: path.trim() }),
      };
      const result = await client.policyExplain(intent);
      setDecision(result);
      return undefined;
    });
  };

  const addRules = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (addAction.pending) return;
    setRulesAttempted(true);
    if (rawRulesError !== null) {
      rulesInputRef.current?.focus();
      return;
    }
    const rules = JSON.parse(rulesText) as unknown[];
    addAction.run(async () => {
      await client.addPolicy(rules);
      setRulesText('');
      setRulesTouched(false);
      setRulesAttempted(false);
      const msg = `${rules.length} rule${rules.length === 1 ? '' : 's'} added to the running policy.`;
      toast.push(msg, 'success');
      return msg;
    });
  };

  const loadFile = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (loadAction.pending) return;
    setFileAttempted(true);
    if (rawFileError !== null) {
      fileInputRef.current?.focus();
      return;
    }
    const target = file.trim();
    loadAction.run(async () => {
      await client.loadPolicy({ file: target });
      setFile('');
      setFileTouched(false);
      setFileAttempted(false);
      const msg = `Loaded rules from ${target}.`;
      toast.push(msg, 'success');
      return msg;
    });
  };

  const decisionTone =
    decision === undefined
      ? 'secondary'
      : decision.action.startsWith('allow')
        ? 'success-subtle'
        : decision.action === 'defer'
          ? 'info-subtle'
          : 'destructive-subtle';

  return (
    <Tabs defaultValue="explain">
      <TabsList className="grid w-full grid-cols-3">
        <TabsTrigger value="explain">Explain</TabsTrigger>
        <TabsTrigger value="add">Add rules</TabsTrigger>
        <TabsTrigger value="load">Load file</TabsTrigger>
      </TabsList>

      <TabsContent value="explain" className="pt-1">
        <form noValidate onSubmit={explain} className="space-y-3">
          <p className="text-ui-sm text-muted-foreground">
            Test whether an attention intent would be allowed, denied, or deferred by the active policy.
          </p>

          <div className="grid grid-cols-1 gap-3 compact:grid-cols-2">
            <Field label="Kind" htmlFor={`${baseId}-kind`}>
              <Select
                id={`${baseId}-kind`}
                aria-label="Attention kind"
                value={kind}
                onValueChange={(next) => setKind(next as '' | NonNullable<PolicyIntent['kind']>)}
              >
                <SelectItem value="">Any kind</SelectItem>
                {KINDS.map((candidate) => (
                  <SelectItem key={candidate} value={candidate}>
                    {candidate}
                  </SelectItem>
                ))}
              </Select>
            </Field>

            <Field label="Agent" htmlFor={`${baseId}-agent`}>
              <Input
                id={`${baseId}-agent`}
                aria-label="Agent"
                value={agent}
                placeholder="e.g. claude-code"
                onChange={(event) => setAgent(event.target.value)}
                spellCheck={false}
              />
            </Field>

            <Field label="Tool" htmlFor={`${baseId}-tool`}>
              <Input
                id={`${baseId}-tool`}
                aria-label="Tool name"
                value={tool}
                placeholder="e.g. Bash"
                onChange={(event) => setTool(event.target.value)}
                spellCheck={false}
              />
            </Field>

            <Field label="Path" htmlFor={`${baseId}-path`}>
              <Input
                id={`${baseId}-path`}
                aria-label="Path"
                value={path}
                placeholder="e.g. src/index.ts"
                onChange={(event) => setPath(event.target.value)}
                spellCheck={false}
              />
            </Field>
          </div>

          <Field label="Command" htmlFor={`${baseId}-command`}>
            <Input
              id={`${baseId}-command`}
              aria-label="Command"
              value={command}
              placeholder="e.g. rm -rf build"
              enterKeyHint="search"
              onChange={(event) => setCommand(event.target.value)}
              spellCheck={false}
            />
          </Field>

          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={explainAction.pending}>
              {explainAction.pending ? 'Explaining…' : 'Explain decision'}
            </Button>
          </div>

          <RefusalNotice refusal={explainAction.refusal} />

          {decision === undefined ? null : (
            <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-3">
              <div className="flex items-center gap-2">
                <Badge variant={decisionTone}>{decision.action}</Badge>
                <span className="text-ui-xs text-muted-foreground">
                  {decision.rule === null ? 'no rule matched' : `rule: ${decision.rule.source}`}
                </span>
              </div>
              <p className="text-ui-sm text-foreground">{decision.reason}</p>
              {decision.rule?.match === undefined ? null : (
                <p className="font-mono text-ui-xs text-muted-foreground">{decision.rule.match}</p>
              )}
            </div>
          )}
        </form>
      </TabsContent>

      <TabsContent value="add" className="pt-1">
        <form noValidate onSubmit={addRules} className="space-y-3">
          <Field
            label="Rules JSON array"
            htmlFor={`${baseId}-rules`}
            required
            hint="Actions: allow_once, allow_always, reject_once, reject_always, abort, defer. Most restrictive match wins. Added to the running policy only."
            error={rulesError}
          >
            <Textarea
              ref={rulesInputRef}
              id={`${baseId}-rules`}
              aria-label="Policy rules as JSON"
              variant="mono"
              value={rulesText}
              required
              onChange={(event) => setRulesText(event.target.value)}
              onBlur={() => setRulesTouched(true)}
              rows={5}
              placeholder={
                '[ { "match": { "kind": "permission", "tool": "Bash" }, "action": "reject_always" } ]'
              }
              spellCheck={false}
              className="font-mono compact:text-ui-sm"
            />
          </Field>

          <Button type="submit" size="sm" disabled={addAction.pending}>
            {addAction.pending ? 'Adding…' : 'Add rules'}
          </Button>

          <RefusalNotice refusal={addAction.refusal} />
        </form>
      </TabsContent>

      <TabsContent value="load" className="pt-1">
        <form noValidate onSubmit={loadFile} className="space-y-3">
          <Field label="Policy file path on server" htmlFor={`${baseId}-file`} required error={fileError}>
            <Input
              ref={fileInputRef}
              id={`${baseId}-file`}
              aria-label="Rules file path on the server"
              value={file}
              required
              placeholder="e.g. /etc/dirijen/policy.json"
              enterKeyHint="done"
              onChange={(event) => setFile(event.target.value)}
              onBlur={() => setFileTouched(true)}
              spellCheck={false}
              autoComplete="off"
            />
          </Field>

          <Button type="submit" size="sm" disabled={loadAction.pending}>
            {loadAction.pending ? 'Loading…' : 'Load file'}
          </Button>

          <RefusalNotice refusal={loadAction.refusal} />
        </form>
      </TabsContent>
    </Tabs>
  );
}
