import { useState } from 'react';
import { Field } from '@/components/field.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select, SelectItem } from '@/components/ui/select.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import type { PolicyExplainResponse, PolicyIntent } from '../../shared/api.ts';
import { usePolicyApi } from '../hooks/app-context.tsx';
import { useAction } from './controls/action.ts';
import { RefusalNotice } from './controls/refusal.tsx';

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

  const [kind, setKind] = useState<'' | NonNullable<PolicyIntent['kind']>>('');
  const [tool, setTool] = useState('');
  const [command, setCommand] = useState('');
  const [path, setPath] = useState('');
  const [agent, setAgent] = useState('');

  const explainAction = useAction();
  const [decision, setDecision] = useState<PolicyExplainResponse | undefined>(undefined);

  const addAction = useAction();
  const [rulesText, setRulesText] = useState('');
  const [rulesError, setRulesError] = useState<string | null>(null);

  const loadAction = useAction();
  const [file, setFile] = useState('');

  const explain = (): void => {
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

  const addRules = (): void => {
    setRulesError(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rulesText);
    } catch (error) {
      setRulesError(
        `Not valid JSON — the request was not sent. ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    if (!Array.isArray(parsed)) {
      setRulesError('The rule set must be a JSON array of rules.');
      return;
    }
    const rules = parsed as unknown[];
    addAction.run(async () => {
      await client.addPolicy(rules);
      setRulesText('');
      const msg = `${rules.length} rule${rules.length === 1 ? '' : 's'} added to the running policy.`;
      toast.push(msg, 'success');
      return msg;
    });
  };

  const loadFile = (): void => {
    const target = file.trim();
    loadAction.run(async () => {
      await client.loadPolicy({ file: target });
      setFile('');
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

      <TabsContent value="explain" className="space-y-3 pt-1">
        <p className="text-ui-sm text-muted-foreground">
          Test whether an attention intent would be allowed, denied, or deferred by the active policy.
        </p>

        <div className="grid grid-cols-1 gap-3 compact:grid-cols-2">
          <Field label="Kind">
            <Select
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

          <Field label="Agent">
            <Input
              aria-label="Agent"
              value={agent}
              placeholder="optional agent id"
              onChange={(event) => setAgent(event.target.value)}
              spellCheck={false}
            />
          </Field>

          <Field label="Tool">
            <Input
              aria-label="Tool name"
              value={tool}
              placeholder="e.g. Bash"
              onChange={(event) => setTool(event.target.value)}
              spellCheck={false}
            />
          </Field>

          <Field label="Path">
            <Input
              aria-label="Path"
              value={path}
              placeholder="e.g. src/index.ts"
              onChange={(event) => setPath(event.target.value)}
              spellCheck={false}
            />
          </Field>
        </div>

        <Field label="Command">
          <Input
            aria-label="Command"
            value={command}
            placeholder="e.g. rm -rf build"
            onChange={(event) => setCommand(event.target.value)}
            spellCheck={false}
          />
        </Field>

        <div className="flex items-center gap-2">
          <Button type="button" size="sm" onClick={explain} disabled={explainAction.pending}>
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
      </TabsContent>

      <TabsContent value="add" className="space-y-3 pt-1">
        <Field
          label="Rules JSON array"
          hint="Actions: allow_once, allow_always, reject_once, reject_always, abort, defer. Most restrictive match wins. Added to the running policy only."
          error={rulesError}
        >
          <Textarea
            aria-label="Policy rules as JSON"
            variant="mono"
            value={rulesText}
            onChange={(event) => {
              setRulesText(event.target.value);
              setRulesError(null);
            }}
            rows={5}
            placeholder={
              '[ { "match": { "kind": "permission", "tool": "Bash" }, "action": "reject_always" } ]'
            }
            spellCheck={false}
            className="font-mono compact:text-ui-sm"
          />
        </Field>

        <Button
          type="button"
          size="sm"
          onClick={addRules}
          disabled={addAction.pending || rulesText.trim() === ''}
        >
          {addAction.pending ? 'Adding…' : 'Add rules'}
        </Button>

        <RefusalNotice refusal={addAction.refusal} />
      </TabsContent>

      <TabsContent value="load" className="space-y-3 pt-1">
        <Field
          label="Policy file path on server"
          hint="Rules loaded from a file persist across server restarts."
        >
          <Input
            aria-label="Rules file path on the server"
            value={file}
            placeholder="/path/to/policy.json"
            onChange={(event) => setFile(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>

        <Button
          type="button"
          size="sm"
          onClick={loadFile}
          disabled={loadAction.pending || file.trim() === ''}
        >
          {loadAction.pending ? 'Loading…' : 'Load file'}
        </Button>

        <RefusalNotice refusal={loadAction.refusal} />
      </TabsContent>
    </Tabs>
  );
}
