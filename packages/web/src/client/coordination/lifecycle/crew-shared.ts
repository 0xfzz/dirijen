import type { CrewPreferences, CrewMotion as StoredCrewMotion } from './preferences.ts';

export type CrewMotion = StoredCrewMotion;

export interface CrewReplyPayload {
  readonly answer?: string;
  readonly option?: string;
  readonly detail?: string;
}

export interface CrewInteractions {
  readonly onSelect: (participantId: string | null) => void;
  readonly onOpenDetails: (participantId: string) => void;
  readonly onOpenChat: (sessionId: string) => void;
  readonly onReply: (messageId: string, payload: CrewReplyPayload) => Promise<void>;
  readonly onResponded: (participantId: string) => void;
  readonly onOpenAgentsPanel?: (() => void) | undefined;
}

export interface CrewSurfaceCommonProps {
  readonly prefs: CrewPreferences;
  readonly motion: CrewMotion;
  readonly now: number;
  readonly connected: boolean;
  readonly thanksId: string | null;
  readonly selectedId: string | null;
  readonly interactions: CrewInteractions;
}
