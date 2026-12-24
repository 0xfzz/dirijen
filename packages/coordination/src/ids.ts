import { randomBytes } from 'node:crypto';
import type { LeaseId, MessageId, ParticipantId, WorkspaceId } from './types.ts';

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

export { channelAddress, isChannelAddress, participantAddress } from './address.ts';
