import type {
  AdapterIntegrationInstallRequest,
  AdapterIntegrationSummary,
  AdapterIntegrationsResponse,
} from '@dirijen/web-sdk';
import { describeError } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  SegmentedControl,
  StatusBadge,
  type StatusTone,
  useToast,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, DownloadSimple, WarningCircle } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOptionalApp } from '../hooks/app-context.tsx';

type IntegrationStatus = AdapterIntegrationsResponse['adapters'][number]['statuses'][number];

const KIND_LABELS: Readonly<Record<string, string>> = {
  mcp: 'MCP',
  skill: 'Skill',
};

function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind.toUpperCase();
}

function kindGroupLabel(kind: string): string {
  return kind === 'skill' ? 'Skills' : kind === 'mcp' ? 'MCP' : kind.toUpperCase();
}

function statusPresentation(status: IntegrationStatus | undefined): {
  label: string;
  tone: StatusTone;
  detail?: string;
} {
  if (status === undefined) return { label: 'Unknown', tone: 'neutral' };
  if (!status.supported) {
    return { label: 'Unsupported', tone: 'neutral', ...(status.detail ? { detail: status.detail } : {}) };
  }
  if (!status.installed) {
    return { label: 'Missing', tone: 'warning', ...(status.detail ? { detail: status.detail } : {}) };
  }
  if (status.upToDate === false) {
    return {
      label: 'Outdated',
      tone: 'warning',
      ...(status.detail ? { detail: status.detail } : {}),
    };
  }
  if (status.detail !== undefined) {
    return { label: 'Needs attention', tone: 'warning', detail: status.detail };
  }
  return { label: 'Installed', tone: 'success', ...(status.location ? { detail: status.location } : {}) };
}

/**
 * Generic manager for every built-in Dirijen harness tool (MCP servers, skills,
 * and future integration kinds). It reads the tool catalog from the server's
 * registry and offers global or per-harness installs into user-level configs.
 *
 * Writes only user-level harness configs (global skills and per-harness MCP
 * config), never into a workspace repository.
 */
export function HarnessToolsPanel() {
  const app = useOptionalApp();
  const toast = useToast();
  const [data, setData] = useState<AdapterIntegrationsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<string>('all');

  const refresh = useCallback(async (): Promise<void> => {
    if (app === null) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const next = await app.client.adapterIntegrations();
      setData(next);
      setError(null);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
    }
  }, [app]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const install = async (
    body: AdapterIntegrationInstallRequest,
    key: string,
    successMessage: string,
  ): Promise<void> => {
    if (app === null) return;
    setInstalling(key);
    let failureMessage: string | null = null;
    try {
      const response = await app.client.installAdapterIntegrations(body);
      const failures = response.results.filter((result) => !result.ok);
      if (failures.length > 0) {
        const message = `${failures.length} tool install${failures.length === 1 ? '' : 's'} failed.`;
        setError(message);
        toast.push(message, 'destructive');
        failureMessage = message;
      } else {
        toast.push(successMessage, 'success');
        setError(null);
      }
      await refresh();
      if (failureMessage !== null) setError(failureMessage);
    } catch (caught) {
      const message = describeError(caught);
      setError(message);
      toast.push(message, 'destructive');
    } finally {
      setInstalling(null);
    }
  };

  const integrations = data?.integrations ?? [];
  const adapters = data?.adapters ?? [];

  const kinds = useMemo<string[]>(() => {
    const present = new Set<string>(integrations.map((integration) => integration.kind));
    const ordered = ['mcp', 'skill'].filter((kind) => present.has(kind));
    return [
      ...ordered,
      ...Array.from(present)
        .filter((kind) => !ordered.includes(kind))
        .sort(),
    ];
  }, [integrations]);

  const activeFilter = kindFilter === 'all' || kinds.includes(kindFilter) ? kindFilter : 'all';
  const visibleIntegrations = useMemo(
    () =>
      activeFilter === 'all'
        ? integrations
        : integrations.filter((integration) => integration.kind === activeFilter),
    [activeFilter, integrations],
  );

  const filterOptions = [
    { value: 'all', label: `All (${integrations.length})` },
    ...kinds.map((kind) => ({
      value: kind,
      label: `${kindGroupLabel(kind)} (${integrations.filter((entry) => entry.kind === kind).length})`,
    })),
  ];

  const statusFor = (adapterId: string, integrationId: string): IntegrationStatus | undefined =>
    adapters
      .find((row) => row.adapterId === adapterId)
      ?.statuses.find((status) => status.id === integrationId);

  const hasWork = adapters.some((row) =>
    row.statuses.some(
      (status) =>
        status.supported && (!status.installed || status.upToDate === false || status.detail !== undefined),
    ),
  );

  const toolHasWork = (integration: AdapterIntegrationSummary): boolean =>
    adapters.some((row) => {
      const status = row.statuses.find((entry) => entry.id === integration.id);
      if (status === undefined || !status.supported) return false;
      return !status.installed || status.upToDate === false || status.detail !== undefined;
    });

  const toolSupported = (integration: AdapterIntegrationSummary): boolean =>
    adapters.some((row) => row.statuses.find((entry) => entry.id === integration.id)?.supported === true);

  return (
    <div data-ui="harness-tools" className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-ui-sm font-semibold text-foreground">Built-in harness tools</h4>
          <p className="mt-0.5 text-ui-xs text-muted-foreground">
            Install Dirijen MCP servers and skills into every harness&apos;s global user config without
            copying files by hand.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={loading || installing !== null || app === null}
            onClick={() => void refresh()}
            className="h-7 gap-1.5 px-2 text-ui-2xs"
          >
            <ArrowsClockwise size={12} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-ui="tools-install-all"
            disabled={loading || installing !== null || app === null || adapters.length === 0}
            onClick={() =>
              void install(
                {},
                'all',
                hasWork
                  ? 'Installed all built-in tools on every harness.'
                  : 'Reapplied all built-in tools on every harness.',
              )
            }
            className="h-7 gap-1.5 px-2 text-ui-2xs"
          >
            <DownloadSimple size={12} aria-hidden="true" />
            <span>
              {installing === 'all' ? 'Installing…' : hasWork ? 'Install all globally' : 'Reapply globally'}
            </span>
          </Button>
        </div>
      </div>

      {integrations.length > 0 && kinds.length > 1 ? (
        <SegmentedControl
          aria-label="Harness tool kind"
          size="sm"
          value={activeFilter}
          onValueChange={setKindFilter}
          options={filterOptions}
        />
      ) : null}

      {error !== null ? (
        <Alert variant="destructive">
          <WarningCircle size={14} className="text-destructive" aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {loading && data === null ? (
        <div className="text-ui-xs text-muted-foreground">Checking harness tools…</div>
      ) : adapters.length === 0 ? (
        <div className="text-ui-xs text-muted-foreground">
          No harnesses are loaded, so there is nothing to configure.
        </div>
      ) : visibleIntegrations.length === 0 ? (
        <div className="text-ui-xs text-muted-foreground">No built-in tools of this kind.</div>
      ) : (
        <div className="space-y-3" data-ui="tools-list">
          {visibleIntegrations.map((integration) => {
            const work = toolHasWork(integration);
            const supported = toolSupported(integration);
            const toolKey = `tool:${integration.id}`;
            return (
              <section
                key={integration.id}
                data-ui="tools-card"
                data-integration-id={integration.id}
                data-integration-kind={integration.kind}
                className="rounded-lg border border-border/70"
              >
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/60 p-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-ui-sm font-medium text-foreground">{integration.title}</span>
                      <Badge variant="outline" size="sm">
                        {kindLabel(integration.kind)}
                      </Badge>
                    </div>
                    <div className="mt-0.5 font-mono text-ui-2xs text-subtle-foreground">
                      {integration.name}
                    </div>
                    {integration.description !== undefined ? (
                      <p className="mt-1 text-ui-xs text-muted-foreground">{integration.description}</p>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    variant={work ? 'outline' : 'ghost'}
                    size="xs"
                    data-ui={`tools-install-${integration.id}`}
                    disabled={installing !== null || app === null || !supported}
                    onClick={() =>
                      void install(
                        { integrationId: integration.id },
                        toolKey,
                        work
                          ? `Installed ${integration.title} globally.`
                          : `Reapplied ${integration.title} globally.`,
                      )
                    }
                    className="h-7 gap-1.5 px-2 text-ui-2xs"
                  >
                    <DownloadSimple size={12} aria-hidden="true" />
                    <span>
                      {installing === toolKey
                        ? 'Installing…'
                        : work
                          ? 'Install globally'
                          : 'Reapply globally'}
                    </span>
                  </Button>
                </div>

                <div className="divide-y divide-border/50">
                  {adapters.map((row) => {
                    const status = statusFor(row.adapterId, integration.id);
                    const presentation = statusPresentation(status);
                    const rowKey = `${integration.id}:${row.adapterId}`;
                    const supportedRow = status?.supported === true;
                    const rowWork =
                      supportedRow &&
                      (status.installed === false ||
                        status.upToDate === false ||
                        status.detail !== undefined);
                    return (
                      <div
                        key={row.adapterId}
                        data-adapter-id={row.adapterId}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-ui-xs font-medium text-foreground">
                              {row.displayName}
                            </span>
                            <span className="truncate font-mono text-ui-2xs text-subtle-foreground">
                              {row.adapterId}
                            </span>
                            <StatusBadge
                              size="sm"
                              tone={presentation.tone}
                              title={presentation.detail ?? integration.description ?? integration.title}
                            >
                              {presentation.label}
                            </StatusBadge>
                          </div>
                          {presentation.detail !== undefined ? (
                            <div
                              className="max-w-96 truncate text-ui-2xs text-subtle-foreground"
                              title={presentation.detail}
                            >
                              {presentation.detail}
                            </div>
                          ) : null}
                        </div>
                        {supportedRow ? (
                          <Button
                            type="button"
                            variant={rowWork ? 'outline' : 'ghost'}
                            size="xs"
                            data-ui={`tools-install-${integration.id}-${row.adapterId}`}
                            disabled={installing !== null || app === null}
                            onClick={() =>
                              void install(
                                { adapterId: row.adapterId, integrationId: integration.id },
                                rowKey,
                                rowWork
                                  ? `Installed ${integration.title} on ${row.displayName}.`
                                  : `Reapplied ${integration.title} on ${row.displayName}.`,
                              )
                            }
                            className="h-7 gap-1 px-1.5 text-ui-2xs touch-or-compact:h-9"
                          >
                            <DownloadSimple size={11} aria-hidden="true" />
                            <span>
                              {installing === rowKey
                                ? 'Installing…'
                                : rowWork
                                  ? 'Install / update'
                                  : 'Reapply'}
                            </span>
                          </Button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <p className="text-ui-2xs text-subtle-foreground">
        Installs write only to user-level harness configs and global skill folders; workspace repositories are
        never modified.
      </p>
    </div>
  );
}
