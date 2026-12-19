import { CoordError } from './types.ts';

/** Canonical journal event types emitted by core primitives. */
export const COORD_CORE_EVENTS = [
  'run.created',
  'run.updated',
  'run.closed',
  'participant.spawned',
  'participant.prompted',
  'participant.turn.started',
  'participant.turn.completed',
  'participant.turn.failed',
  'participant.blocked',
  'participant.settled',
  'participant.cancelled',
  'message.sent',
  'message.channel',
  'message.question',
  'message.answered',
  'message.expired',
  'state.updated',
  'state.deleted',
  'workspace.created',
  'workspace.integrated',
  'workspace.discarded',
  'attention.escalated',
  'attention.resolved',
] as const;

export type CoordCoreEventType = (typeof COORD_CORE_EVENTS)[number];

/** Events that mean an agent is waiting for a reply (always interrupt `wait`). */
export const COORD_ASK_EVENT_TYPES = ['message.question', 'attention.escalated'] as const;

export const RECIPE_EVENT_PREFIX = 'recipe.';

export function isCoreEventType(type: string): type is CoordCoreEventType {
  return (COORD_CORE_EVENTS as readonly string[]).includes(type);
}

export function isRecipeEventType(type: string): boolean {
  return type.startsWith(RECIPE_EVENT_PREFIX) && type.length > RECIPE_EVENT_PREFIX.length;
}

export function assertEventType(type: string): void {
  if (typeof type !== 'string' || type.trim() === '') {
    throw new CoordError('INVALID_STATE', 'event type must be a non-empty string');
  }
  if (!isCoreEventType(type) && !isRecipeEventType(type)) {
    throw new CoordError(
      'INVALID_STATE',
      `unknown event type '${type}'`,
      `Use a core event or a '${RECIPE_EVENT_PREFIX}<name>.<event>' recipe event.`,
    );
  }
}
