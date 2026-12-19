import { randomBytes } from 'node:crypto';
import type { Address, LeaseId, MessageId, ParticipantId, WorkspaceId } from './types.ts';

function token(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

export function newParticipantId(): ParticipantId {
  return token('p') as ParticipantId;
}

export function newMessageId(): MessageId {
  return token('msg') as MessageId;
}

export function newLeaseId(): LeaseId {
  return token('lse') as LeaseId;
}

export function newWorkspaceId(): WorkspaceId {
  return token('ws') as WorkspaceId;
}

export function participantAddress(id: ParticipantId): Address {
  return `agent:${id}` as Address;
}

const CHANNEL_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function channelAddress(slug: string): Address {
  const cleaned = slug.startsWith('channel:') ? slug.slice('channel:'.length).trim() : slug.trim();
  if (!CHANNEL_SLUG_RE.test(cleaned)) {
    throw new Error(`invalid channel slug '${slug}'`);
  }
  return `channel:${cleaned}` as Address;
}

export function isChannelAddress(address: string): boolean {
  return address.startsWith('channel:');
}

export function isCoordinatorAddress(address: string): boolean {
  return address.startsWith('agent:');
}

export function addressForSubject(subjectId: ParticipantId): Address {
  return participantAddress(subjectId);
}
