/**
 * Session facts shown at the top of the Activity tab; the run timeline sits
 * below them in a disclosure so the facts read first. Rows without data are omitted.
 */

import type { Session } from '@dirijen/web-sdk';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { useEffect, useState } from 'react';
import { useOptionalApp } from '../../hooks/app-context.tsx';
import { useModelCatalogue } from '../../hooks/use-model-catalogue.ts';
import { shortHarnessName } from '../../lib/adapter-meta-registry.ts';
import { resolveHarnessMeta } from '../../lib/harness-meta.tsx';
import { liveModelLabel, modelLabel } from '../../lib/live-values.ts';

/** Workspace display name; null while loading or when the lookup fails. */
function useWorkspaceName(workspaceId: string): string | null {
  const app = useOptionalApp();
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    setName(null);
    if (app === null) return;
    let active = true;
    // Promise.resolve().then keeps a synchronous throw from the client inside the rejection path.
    void Promise.resolve()
      .then(() => app.client.workspace(workspaceId))
      .then((workspace) => {
        if (active) setName(workspace.name.trim() || null);
      })
      .catch(() => {
        if (active) setName(null);
      });
    return () => {
      active = false;
    };
  }, [app, workspaceId]);
  return name;
}

function approvalLabel(session: Session): string | null {
  const mode = session.permissionMode;
  if (mode === undefined || mode === null || mode === '') return null;
  const match = session.availableModes.find((candidate) => candidate.id === mode);
  return match?.name?.trim() || mode;
}

function FactRow({
  label,
  value,
  title,
}: {
  readonly label: string;
  readonly value: string;
  readonly title?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="type-dense-table text-muted-foreground">{label}</dt>
      <dd className="m-0 truncate text-ui-xs text-foreground" title={title ?? value}>
        {value}
      </dd>
    </div>
  );
}

export const ActivityFacts = defineSurface('agents.facts', ActivityFactsView);

function ActivityFactsView({ session }: { readonly session: Session }) {
  const workspaceName = useWorkspaceName(session.workspaceId);
  const approval = approvalLabel(session);
  const models = useModelCatalogue(session.adapterId);
  const model = modelLabel(models, liveModelLabel(session));
  const harness = shortHarnessName(resolveHarnessMeta(session.adapterId).label);
  const assistant = model === '' ? harness : `${harness} · ${model}`;

  return (
    <dl className="m-0 flex flex-col gap-3.5 px-3 pt-3.5 pb-2" data-ui="coordination-activity-facts">
      {workspaceName !== null ? <FactRow label="Workspace" value={workspaceName} /> : null}
      <FactRow label="Folder" value={session.cwd} />
      {approval !== null ? <FactRow label="Approval" value={approval} /> : null}
      <FactRow label="Assistant" value={assistant} />
    </dl>
  );
}
