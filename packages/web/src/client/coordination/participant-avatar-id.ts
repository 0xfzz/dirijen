import type { CoordParticipantDto } from '@dirijen/web-sdk/client';

/** Stable avatar seed: profile id, then role, then display name, then participant id. */
export function participantAvatarId(
  participant: Pick<CoordParticipantDto, 'id' | 'name' | 'profileId' | 'role'>,
): string {
  return (
    participant.profileId?.trim() || participant.role?.trim() || participant.name?.trim() || participant.id
  );
}
