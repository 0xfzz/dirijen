import type { AdapterInfo, Message, QuotaWindow, Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { Button, defineSurface, useToast } from '@dirijen/web-sdk/ui';
import { shortPath } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, WarningCircle } from '@phosphor-icons/react';
import { type CSSProperties, type ReactNode, useEffect, useState } from 'react';
import { useContextReading } from '../composer/toolbar/composer-context-meter.tsx';
import {
  formatQuotaReset,
  formatUsedPercent,
  formatWindowDuration,
  isShortQuotaWindow,
  quotaDisabled,
  quotaFillClass,
  quotaLevel,
} from '../lib/quota.ts';
import { sessionIsBusy } from '../sidebar/session-title.ts';
import { useAction } from '../thread/controls/action.ts';
import { availability, firstReason, idleAvailability } from '../thread/controls/capability.ts';
import { compactionNote } from '../thread/controls/compaction-note.ts';
import { type McpClient, McpServersList, useSessionMcp } from '../thread/controls/mcp-servers-list.tsx';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import { ApprovalRows } from './chat-details-approval.tsx';

export interface CompactChatDetailsProps {
  readonly client: McpClient & Pick<SessionApi, 'compact'>;
  /** Absent with an injected client (gallery, tests), which cannot switch modes. */
  readonly modeClient: Pick<SessionApi, 'setMode'> | undefined;
  readonly session: Session;
  readonly adapter: AdapterInfo | undefined;
  readonly messages: readonly Message[];
  /** Merged quota windows, shortest first. */
  readonly quota: readonly QuotaWindow[];
  /** Waiting requests are built by the overview so desktop and phone share them. */
  readonly waitingBody: ReactNode;
  /** Further rows (session, controls, commands), each opening its own body. */
  readonly sections: readonly CompactDetailsSection[];
}

export interface CompactDetailsSection {
  readonly id: string;
  readonly title: string;
  readonly value?: string | undefined;
  readonly content: ReactNode;
}

interface DetailRowProps {
  readonly dataUi: string;
  readonly title: string;
  readonly value?: ReactNode;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children?: ReactNode;
}

/** One line of the phone details list: name, current value, and a body that opens in place. */
function DetailRow({ dataUi, title, value, open, onToggle, children }: DetailRowProps) {
  return (
    <li data-ui={dataUi}>
      <Button
        type="button"
        variant="ghost"
        size="touch"
        align="start"
        aria-expanded={open}
        onClick={onToggle}
        className="w-full px-2.5 font-normal"
      >
        <span className="shrink-0">{title}</span>
        <span className="ml-auto min-w-0 truncate text-muted-foreground">{value}</span>
        <CaretRight
          size={14}
          aria-hidden="true"
          className={cn('shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')}
        />
      </Button>
      {open ? <div className="space-y-2 px-2.5 pt-1 pb-3">{children}</div> : null}
    </li>
  );
}

/** Derived display metrics for the phone Details sheet rows. */
function buildCompactDetailsView(
  session: Session,
  adapter: AdapterInfo | undefined,
  quota: readonly QuotaWindow[],
  servers: readonly { readonly status: string }[],
  view: ReturnType<typeof useContextReading>['view'],
) {
  const percent = view.hasPercent ? view.percentLabel : null;

  const shortWindow = quota.find(
    (window) => isShortQuotaWindow(window) && !quotaDisabled(window) && window.usedPercent !== undefined,
  );
  const usedPercent = shortWindow?.usedPercent ?? 0;
  const level = shortWindow === undefined ? 'normal' : quotaLevel(shortWindow);
  const fillClass = level === 'normal' ? 'bg-foreground' : quotaFillClass(level);
  const windowName = shortWindow ? `${formatWindowDuration(shortWindow.windowSeconds ?? 0)} usage` : '';
  const reset = shortWindow ? formatQuotaReset(shortWindow.resetsAt) : '';
  const usageDetail = shortWindow
    ? `${formatUsedPercent(usedPercent)}${reset === '' ? '' : ` · ${reset.charAt(0).toLowerCase()}${reset.slice(1)}`}`
    : '';

  const compactReason = firstReason(availability(adapter, 'compact'), idleAvailability(session.state));
  return {
    percent,
    shortWindow,
    usedPercent,
    fillClass,
    windowName,
    usageDetail,
    canTidy: compactReason === null,
    needsSignIn: servers.filter((server) => server.status === 'needs_auth').length,
    failed: servers.filter((server) => server.status === 'failed').length,
    cwd: session.cwd.trim(),
  };
}

function ToolsStatus({
  count,
  needsSignIn,
  failed,
}: {
  readonly count: number;
  readonly needsSignIn: number;
  readonly failed: number;
}) {
  if (needsSignIn > 0) {
    return (
      <span className="inline-flex items-center gap-1 text-warning">
        <WarningCircle size={13} aria-hidden="true" />
        {`${needsSignIn} needs sign-in`}
      </span>
    );
  }
  if (failed > 0) return <span className="text-destructive">{`${failed} failed`}</span>;
  return <>{count === 0 ? 'None' : String(count)}</>;
}

/** Approval mode as the harness declares it, or nothing when it offers no choice. */
function approvalName(session: Session, adapter: AdapterInfo | undefined): string | null {
  const modes =
    session.availableModes.length > 0 ? session.availableModes : (adapter?.permissions.modes ?? []);
  if (modes.length === 0) return null;
  const current = session.permissionMode ?? null;
  return current === null ? 'Harness default' : (modes.find((mode) => mode.id === current)?.name ?? current);
}

function UsageBar({
  label,
  percent,
  fillClass,
}: {
  readonly label: string;
  readonly percent: number;
  readonly fillClass: string;
}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      className="h-1.25 overflow-hidden rounded-full bg-border/60"
    >
      <div
        className={cn('h-full w-(--quota-w) rounded-full transition-[width] duration-300', fillClass)}
        style={{ '--quota-w': `${Math.min(100, Math.max(0, percent))}%` } as CSSProperties}
      />
    </div>
  );
}

export const CompactChatDetails = defineSurface('inspector.chatDetails', CompactChatDetailsView);

/**
 * Phone "Details" sheet: one flat list, a line per fact. Each row shows only data the
 * harness reported; an action the harness cannot run is hidden, not explained.
 */
function CompactChatDetailsView({
  client,
  modeClient,
  session,
  adapter,
  messages,
  quota,
  waitingBody,
  sections,
}: CompactChatDetailsProps) {
  const toast = useToast();
  const action = useAction();
  const { servers } = useSessionMcp(client, session);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const row = (id: string) => ({
    open: openRow === id,
    onToggle: () => setOpenRow((current) => (current === id ? null : id)),
  });
  const { view } = useContextReading(session, messages, sessionIsBusy(session.state));
  const vm = buildCompactDetailsView(session, adapter, quota, servers, view);
  const approval = approvalName(session, adapter);

  useEffect(() => {
    if (action.note !== null) toast.push(action.note, action.noteVariant);
  }, [action.note, action.noteVariant, toast]);

  const tidy = (): void => {
    action.run(async () => compactionNote(await client.compact(session.id)));
  };

  return (
    <div data-ui="chat-details-compact" className="flex flex-col gap-2 px-3 pt-1 pb-4">
      {waitingBody}
      <ul>
        {approval === null || modeClient === undefined ? null : (
          <DetailRow dataUi="chat-details-safety" title="Approval" value={approval} {...row('approval')}>
            <ApprovalRows client={modeClient} session={session} adapter={adapter} />
          </DetailRow>
        )}
        <DetailRow
          dataUi="chat-details-context"
          title="Context used"
          value={vm.percent ?? 'No reading yet'}
          {...row('context')}
        >
          {vm.canTidy ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-ui="chat-details-tidy-memory"
              loading={action.pending}
              onClick={tidy}
            >
              Tidy up memory
            </Button>
          ) : (
            <p className="type-caption text-muted-foreground">
              Memory cannot be tidied while the chat is busy, or by this harness.
            </p>
          )}
          <RefusalNotice refusal={action.refusal} />
        </DetailRow>
        {vm.shortWindow === undefined ? null : (
          <DetailRow
            dataUi="chat-details-usage"
            title={vm.windowName}
            value={vm.usageDetail}
            {...row('usage')}
          >
            <UsageBar label={vm.windowName} percent={vm.usedPercent} fillClass={vm.fillClass} />
          </DetailRow>
        )}
        <DetailRow
          dataUi="chat-details-tools"
          title="Connected tools"
          value={<ToolsStatus count={servers.length} needsSignIn={vm.needsSignIn} failed={vm.failed} />}
          {...row('tools')}
        >
          <McpServersList client={client} session={session} adapter={adapter} variant="panel" bare />
        </DetailRow>
        {vm.cwd === '' ? null : (
          <DetailRow
            dataUi="chat-details-folder"
            title="Working folder"
            value={shortPath(vm.cwd, 1)}
            {...row('folder')}
          >
            <p className="break-all type-identifier text-foreground">{vm.cwd}</p>
          </DetailRow>
        )}
        {sections.map((section) => (
          <DetailRow
            key={section.id}
            dataUi={`chat-details-${section.id}`}
            title={section.title}
            value={section.value}
            {...row(section.id)}
          >
            {section.content}
          </DetailRow>
        ))}
      </ul>
    </div>
  );
}
