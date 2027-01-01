import type { PolicyExplainResponse, PolicyIntent } from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  defineSurface,
  Field,
  Input,
  Select,
  SelectItem,
  Separator,
} from '@dirijen/web-sdk/ui';
import { type FormEvent, useId, useState } from 'react';
import { usePolicyApi } from '../../hooks/app-context.tsx';
import { useAction } from '../../thread/controls/action.ts';
import { RefusalNotice } from '../../thread/controls/refusal.tsx';

/** Core's attention kinds, typed against the wire so a renamed kind fails the build here. */
const KINDS: ReadonlyArray<NonNullable<PolicyIntent['kind']>> = [
  'permission',
  'question',
  'form',
  'plan',
  'auth',
  'trust',
  'limit',
];

function decisionVariant(action: string): 'success-subtle' | 'info-subtle' | 'destructive-subtle' {
  if (action.startsWith('allow')) return 'success-subtle';
  if (action === 'defer') return 'info-subtle';
  return 'destructive-subtle';
}

export const PolicyExplainCard = defineSurface('settingsPane.policyExplain', PolicyExplainCardView);

/**
 * "Explain an approval intent": asks the active policy what it would decide for
 * one intent. Pure read — nothing is written to the host.
 */
function PolicyExplainCardView({ sessionId }: { sessionId?: string | undefined }) {
  const client = usePolicyApi();
  const baseId = useId();
  const explainAction = useAction();
  const [kind, setKind] = useState<'' | NonNullable<PolicyIntent['kind']>>('');
  const [tool, setTool] = useState('');
  const [command, setCommand] = useState('');
  const [path, setPath] = useState('');
  const [agent, setAgent] = useState('');
  const [decision, setDecision] = useState<PolicyExplainResponse | undefined>(undefined);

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
      setDecision(await client.policyExplain(intent));
      return undefined;
    });
  };

  return (
    <>
      <Separator className="md:hidden" />
      <section
        aria-labelledby={`${baseId}-title`}
        className="space-y-3 pt-4 md:rounded-lg md:border md:border-border md:bg-card md:p-4"
      >
        <div>
          <h3 id={`${baseId}-title`} className="text-ui-sm font-medium text-foreground">
            Explain an approval intent
          </h3>
          <p className="mt-1 text-ui-xs text-muted-foreground">
            Test whether an intent would be allowed, denied, or deferred by the active policy.
          </p>
        </div>
        <form noValidate onSubmit={explain} className="space-y-3">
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
            <Field label="Tool" htmlFor={`${baseId}-tool`}>
              <Input
                id={`${baseId}-tool`}
                aria-label="Tool name"
                value={tool}
                placeholder="e.g. Bash"
                spellCheck={false}
                onChange={(event) => setTool(event.target.value)}
              />
            </Field>
            <Field label="Command" htmlFor={`${baseId}-command`} className="compact:col-span-2">
              <Input
                id={`${baseId}-command`}
                aria-label="Command"
                value={command}
                placeholder="e.g. rm -rf build"
                spellCheck={false}
                onChange={(event) => setCommand(event.target.value)}
              />
            </Field>
            <Field label="Agent" htmlFor={`${baseId}-agent`}>
              <Input
                id={`${baseId}-agent`}
                aria-label="Agent"
                value={agent}
                placeholder="e.g. my-harness"
                spellCheck={false}
                onChange={(event) => setAgent(event.target.value)}
              />
            </Field>
            <Field label="Path" htmlFor={`${baseId}-path`}>
              <Input
                id={`${baseId}-path`}
                aria-label="Path"
                value={path}
                placeholder="e.g. src/index.ts"
                spellCheck={false}
                onChange={(event) => setPath(event.target.value)}
              />
            </Field>
          </div>

          <Button type="submit" size="sm" variant="outline" loading={explainAction.pending}>
            Explain intent
          </Button>
          <RefusalNotice refusal={explainAction.refusal} />

          {decision === undefined ? null : (
            <div className="space-y-1.5 rounded-lg border border-border bg-surface-panel p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={decisionVariant(decision.action)}>{decision.action}</Badge>
                <span className="text-ui-xs text-muted-foreground">
                  {decision.rule === null ? 'No rule matched' : `Rule ${decision.rule.source} matched`}
                </span>
              </div>
              {decision.rule?.match === undefined ? null : (
                <p className="type-identifier text-muted-foreground">{decision.rule.match}</p>
              )}
              <p className="text-ui-sm text-foreground">{decision.reason}</p>
            </div>
          )}
        </form>
      </section>
    </>
  );
}
