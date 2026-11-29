import { CaretDown, ShieldWarning } from '@phosphor-icons/react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select } from '@/components/ui/select.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import type { PolicyExplainResponse, PolicyIntent } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import { useAction } from './controls/action.ts';
import { NoteLine, RefusalNotice } from './controls/refusal.tsx';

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
 * The policy surface: explain a decision, add rules, load a rules file.
 *
 * These are the three things a person needs when a harness asks and nobody wants
 * to answer by hand:
 *
 *   - `POST /api/policy/explain` — "would this be allowed, and by which rule?"
 *     reads back core's own `Decision` (action, rule, reason), so nothing is
 *     re-derived here;
 *   - `POST /api/policy` — add rule objects to the running policy;
 *   - `POST /api/policy/load` — load a rules FILE from the server's disk.
 *
 * A refusal is shown with core's `code` and `hint`. A JSON syntax error in the
 * rule editor is ours to explain (the request never leaves the browser), and it
 * says exactly that.
 */
export function PolicyPanel({
  sessionId,
  defaultOpen = false,
}: {
  sessionId?: string | undefined;
  /** Render the three operations expanded (the detail panel keeps it collapsed). */
  defaultOpen?: boolean | undefined;
}) {
  const { client } = useApp();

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
      setRulesError('The rule set must be a JSON array of rules (or { "rules": [...] }).');
      return;
    }
    const rules = parsed as unknown[];
    addAction.run(async () => {
      await client.addPolicy(rules);
      setRulesText('');
      return `${rules.length} rule${rules.length === 1 ? '' : 's'} added to the running policy.`;
    });
  };

  const loadFile = (): void => {
    const target = file.trim();
    loadAction.run(async () => {
      await client.loadPolicy({ file: target });
      setFile('');
      return `Loaded rules from ${target}.`;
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
    <Collapsible defaultOpen={defaultOpen} className="rounded-md border border-border">
      <CollapsibleTrigger variant="default" className="flex w-full items-center gap-2 px-3 py-2 text-left">
        <ShieldWarning size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 text-ui-sm font-medium text-foreground">Policy</span>
        <CaretDown size={13} aria-hidden="true" className="shrink-0 text-muted-foreground" />
      </CollapsibleTrigger>

      <CollapsibleContent>
        <div className="space-y-4 border-t border-border px-3 py-3">
          <div className="space-y-2">
            <span className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
              Explain a decision
            </span>

            <Select
              aria-label="Attention kind"
              value={kind}
              onChange={(event) => setKind(event.target.value as '' | NonNullable<PolicyIntent['kind']>)}
            >
              <option value="">Any kind</option>
              {KINDS.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {candidate}
                </option>
              ))}
            </Select>

            <Input
              aria-label="Tool name"
              value={tool}
              placeholder="tool (e.g. Bash)"
              onChange={(event) => setTool(event.target.value)}
              spellCheck={false}
            />
            <Input
              aria-label="Command"
              value={command}
              placeholder="command (e.g. rm -rf build)"
              onChange={(event) => setCommand(event.target.value)}
              spellCheck={false}
            />
            <Input
              aria-label="Path"
              value={path}
              placeholder="path (e.g. src/index.ts)"
              onChange={(event) => setPath(event.target.value)}
              spellCheck={false}
            />
            <Input
              aria-label="Agent"
              value={agent}
              placeholder="agent"
              onChange={(event) => setAgent(event.target.value)}
              spellCheck={false}
            />

            <Button type="button" size="sm" onClick={explain} disabled={explainAction.pending}>
              {explainAction.pending ? 'Explaining…' : 'Explain'}
            </Button>

            <RefusalNotice refusal={explainAction.refusal} />

            {decision === undefined ? null : (
              <div className="space-y-1 rounded-md border border-border bg-muted/30 p-2">
                <div className="flex items-center gap-2">
                  <Badge variant={decisionTone}>{decision.action}</Badge>
                  <span className="text-ui-2xs text-muted-foreground">
                    {decision.rule === null ? 'no rule matched' : `rule: ${decision.rule.source}`}
                  </span>
                </div>
                <p className="text-ui-sm text-foreground">{decision.reason}</p>
                {decision.rule?.match === undefined ? null : (
                  <p className="font-mono text-ui-2xs text-muted-foreground">{decision.rule.match}</p>
                )}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <span className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
              Add rules
            </span>
            <Textarea
              aria-label="Policy rules as JSON"
              value={rulesText}
              onChange={(event) => setRulesText(event.target.value)}
              rows={4}
              placeholder={
                '[ { "match": { "kind": "permission", "tool": "Bash" }, "action": "reject_always" } ]'
              }
              spellCheck={false}
              className="font-mono text-ui-sm"
            />
            <p className="text-ui-2xs text-muted-foreground">
              A rule is <span className="font-mono">{'{ match: {…}, action }'}</span>. Actions are allow_once,
              allow_always, reject_once, reject_always, abort and defer; the most restrictive matching rule
              wins. Rules are added to the running policy only — a file is what survives a restart.
            </p>
            <Button
              type="button"
              size="sm"
              onClick={addRules}
              disabled={addAction.pending || rulesText.trim() === ''}
            >
              {addAction.pending ? 'Adding…' : 'Add rules'}
            </Button>
            {rulesError === null ? null : (
              <p role="alert" className="text-ui-2xs text-destructive">
                {rulesError}
              </p>
            )}
            <RefusalNotice refusal={addAction.refusal} />
            <NoteLine note={addAction.note} />
          </div>

          <div className="space-y-2">
            <span className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
              Load a rules file
            </span>
            <Input
              aria-label="Rules file path on the server"
              value={file}
              placeholder="/path/to/policy.json"
              onChange={(event) => setFile(event.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={loadFile}
              disabled={loadAction.pending || file.trim() === ''}
            >
              {loadAction.pending ? 'Loading…' : 'Load file'}
            </Button>
            <RefusalNotice refusal={loadAction.refusal} />
            <NoteLine note={loadAction.note} />
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
