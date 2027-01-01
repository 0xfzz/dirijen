import type { McpServerConnectionState, McpServerStatus, Session } from '@dirijen/web-sdk';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type McpClient, useSessionMcp } from '../thread/controls/mcp-servers-list.tsx';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import {
  CHAT_DETAILS_SECTION,
  InspectorDisclosure,
  type InspectorDisclosureTone,
} from './inspector-disclosure.tsx';

/** The design's short status words; `needs_auth` is the one the user must act on. */
const STATUS_LABEL: Readonly<Record<McpServerConnectionState, { label: string; tone: string }>> = {
  connected: { label: 'Ready', tone: 'text-positive' },
  needs_auth: { label: 'Sign in', tone: 'text-warning' },
  failed: { label: 'Failed', tone: 'text-destructive' },
  connecting: { label: 'Connecting', tone: 'text-muted-foreground' },
  disabled: { label: 'Disabled', tone: 'text-muted-foreground' },
  configured: { label: 'Configured', tone: 'text-muted-foreground' },
};

function ToolRow({ server }: { readonly server: McpServerStatus }) {
  const meta = STATUS_LABEL[server.status];
  return (
    <li
      data-mcp-server={server.name}
      data-mcp-status={server.status}
      className={cn(
        'flex h-7.5 items-center justify-between gap-2 rounded-md border px-2.5 text-ui-xs',
        server.status === 'needs_auth' ? 'border-warning-border bg-warning-soft' : 'border-border bg-card',
      )}
    >
      <span className="min-w-0 truncate text-foreground">{server.name}</span>
      <span className={cn('shrink-0', meta.tone)}>{meta.label}</span>
    </li>
  );
}

export const ConnectedToolsSection = defineSurface('inspector.chatDetails.tools', ConnectedToolsSectionView);

/**
 * "Connected tools" with the attention count in the header and one row per MCP
 * server. Reads the same deduplicated MCP cache as the full list in "More
 * options", so opening both costs one request.
 */
function ConnectedToolsSectionView({
  client,
  session,
}: {
  readonly client: McpClient;
  readonly session: Session;
}) {
  const { servers, loading, refusal } = useSessionMcp(client, session);
  const needsSignIn = servers.filter((server) => server.status === 'needs_auth').length;
  const failed = servers.filter((server) => server.status === 'failed').length;
  const tone: InspectorDisclosureTone = needsSignIn + failed > 0 ? 'attention' : 'heading';
  const title =
    needsSignIn > 0
      ? `Connected tools · ${needsSignIn} needs sign-in`
      : failed > 0
        ? `Connected tools · ${failed} failed`
        : 'Connected tools';

  return (
    <section className={CHAT_DETAILS_SECTION} data-ui="chat-details-tools">
      <InspectorDisclosure title={title} tone={tone}>
        {servers.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {servers.map((server) => (
              <ToolRow key={server.name} server={server} />
            ))}
          </ul>
        ) : (
          <p className="type-caption text-muted-foreground">
            {loading ? 'Discovering MCP servers…' : 'No MCP servers configured or reported.'}
          </p>
        )}
        <RefusalNotice refusal={refusal} />
      </InspectorDisclosure>
    </section>
  );
}
