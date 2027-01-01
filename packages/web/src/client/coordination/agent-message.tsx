/**
 * A message another agent sent into this chat arrives as `[message from agent:p_…] body`.
 * The bubble drops that prefix and a header names the sender, so it does not read as
 * something the person typed.
 */

import type { CoordParticipantDto, Message } from '@dirijen/web-sdk';
import { Button, defineSurface } from '@dirijen/web-sdk/ui';
import { ArrowDownRight } from '@phosphor-icons/react';
import { useShellActions } from '../lib/shell-actions.ts';
import { useCoordinationRun } from './use-coordination-run.ts';

/** Anchored and limited to participant addresses, so ordinary prose is left alone. */
const PREFIX = /^\[message from (agent:p_[A-Za-z0-9_]+)\] /;

export interface AgentMessage {
  /** The sender's participant address. */
  readonly from: string;
  /** The message without its prefix. */
  readonly message: Message;
}

export function splitAgentMessage(message: Message): AgentMessage | null {
  if (message.role !== 'user') return null;
  const index = message.blocks.findIndex((block) => block.type === 'text');
  const block = message.blocks[index];
  if (block?.type !== 'text') return null;
  const match = PREFIX.exec(block.text);
  const from = match?.[1];
  if (match === null || from === undefined) return null;
  const blocks = message.blocks.with(index, { ...block, text: block.text.slice(match[0].length) });
  return { from, message: { ...message, blocks } };
}

export function agentSenderLabel(sender: CoordParticipantDto | undefined): string {
  if (sender === undefined) return 'another agent';
  if (sender.role === 'coordinator') return 'the coordinator';
  return `“${sender.name ?? sender.role}”`;
}

export const AgentMessageHeader = defineSurface('transcript.agentMessage', AgentMessageHeaderView);

function AgentMessageHeaderView({
  from,
  sessionId,
}: {
  readonly from: string;
  /** The chat that received the message; its run knows the sender. */
  readonly sessionId: string;
}) {
  const run = useCoordinationRun(sessionId);
  const shellActions = useShellActions();
  const sender = run.participants.find((participant) => participant.address === from);
  const senderSessionId = sender?.sessionId ?? null;
  const label = (
    <>
      <ArrowDownRight size={12} aria-hidden="true" />
      <span className="truncate">From {agentSenderLabel(sender)}</span>
    </>
  );
  // With no chat to open this is only a caption; a disabled button would fade it out.
  if (senderSessionId === null) {
    return (
      <span
        data-ui="agent-message-from"
        className="flex max-w-full items-center gap-1 px-2 type-caption text-muted-foreground"
      >
        {label}
      </span>
    );
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      data-ui="agent-message-from"
      className="max-w-full gap-1 text-muted-foreground"
      onClick={() => shellActions?.openSessions([senderSessionId])}
    >
      {label}
    </Button>
  );
}
