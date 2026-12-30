import { CoordError } from './types.ts';

/** Canonical journal event types emitted by core primitives. */
export const COORD_CORE_EVENTS = [
  'run.created',
  'run.updated',
  'run.closed',
  'run.budget',
  'participant.spawned',
  'participant.prompted',
  'participant.turn.started',
  'participant.turn.completed',
  'participant.turn.failed',
  'participant.blocked',
  'participant.settled',
  'participant.cancelled',
  'coordinator.detached',
  'coordinator.adopted',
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

const NAMESPACE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function normalizeNamespace(namespace: string): string {
  if (typeof namespace !== 'string') {
    throw new CoordError('INVALID_STATE', 'event namespace must be a non-empty string');
  }
  const trimmed = namespace.endsWith('.') ? namespace.slice(0, -1) : namespace;
  const segments = trimmed.split('.');
  if (
    trimmed === '' ||
    trimmed.endsWith('.') ||
    !segments.every((segment) => NAMESPACE_SEGMENT_RE.test(segment))
  ) {
    throw new CoordError(
      'INVALID_STATE',
      `invalid event namespace '${namespace}' (use dot-separated alphanumeric segments)`,
    );
  }
  return trimmed;
}

export interface EventTypeRegistryOptions {
  /** Seed the built-in core event vocabulary and `recipe` namespace (default true). */
  readonly includeDefaults?: boolean;
  /** Additional event types to register as core events. */
  readonly coreEvents?: readonly string[];
  /** Additional event namespaces to accept (`<namespace>.<event>`). */
  readonly namespaces?: readonly string[];
}

/**
 * Injectable journal event-type registry.
 *
 * Core events are accepted verbatim; registered namespaces accept any event
 * type with a non-empty suffix after `<namespace>.`. The default registry is
 * seeded with the historical core vocabulary and `recipe` namespace so
 * existing behaviour stays backward compatible.
 */
export class EventTypeRegistry {
  private readonly core = new Set<string>();
  private readonly namespaceSet = new Set<string>();

  constructor(options: EventTypeRegistryOptions = {}) {
    if (options.includeDefaults !== false) {
      this.registerCore(COORD_CORE_EVENTS);
      this.registerNamespace('recipe');
    }
    if (options.coreEvents !== undefined) this.registerCore(options.coreEvents);
    if (options.namespaces !== undefined) {
      for (const namespace of options.namespaces) this.registerNamespace(namespace);
    }
  }

  registerCore(types: string | readonly string[]): this {
    const list = typeof types === 'string' ? [types] : types;
    for (const type of list) {
      if (typeof type !== 'string' || type.trim() === '') {
        throw new CoordError('INVALID_STATE', 'event type must be a non-empty string');
      }
      this.core.add(type);
    }
    return this;
  }

  registerNamespace(namespace: string): this {
    this.namespaceSet.add(normalizeNamespace(namespace));
    return this;
  }

  coreEvents(): readonly string[] {
    return [...this.core];
  }

  namespaces(): readonly string[] {
    return [...this.namespaceSet];
  }

  isCoreEventType(type: string): boolean {
    return this.core.has(type);
  }

  isNamespacedEventType(type: string): boolean {
    if (typeof type !== 'string') return false;
    for (const namespace of this.namespaceSet) {
      const prefix = `${namespace}.`;
      if (type.startsWith(prefix) && type.length > prefix.length) return true;
    }
    return false;
  }

  isRegisteredEventType(type: string): boolean {
    return this.isCoreEventType(type) || this.isNamespacedEventType(type);
  }

  assertEventType(type: string): void {
    if (typeof type !== 'string' || type.trim() === '') {
      throw new CoordError('INVALID_STATE', 'event type must be a non-empty string');
    }
    if (!this.isRegisteredEventType(type)) {
      throw new CoordError(
        'INVALID_STATE',
        `unknown event type '${type}'`,
        `Use a registered core event or a registered namespace event (for example '${RECIPE_EVENT_PREFIX}<name>.<event>').`,
      );
    }
  }
}

export function createEventTypeRegistry(options?: EventTypeRegistryOptions): EventTypeRegistry {
  return new EventTypeRegistry(options);
}

/** Default registry used by legacy helpers; services create fresh seeded instances. */
export const DEFAULT_EVENT_TYPE_REGISTRY = new EventTypeRegistry();

export function isCoreEventType(type: string): type is CoordCoreEventType {
  return DEFAULT_EVENT_TYPE_REGISTRY.isCoreEventType(type);
}

export function isRecipeEventType(type: string): boolean {
  return (
    typeof type === 'string' &&
    type.startsWith(RECIPE_EVENT_PREFIX) &&
    type.length > RECIPE_EVENT_PREFIX.length
  );
}

export function isNamespaceEventType(type: string): boolean {
  return DEFAULT_EVENT_TYPE_REGISTRY.isNamespacedEventType(type);
}

export function assertEventType(
  type: string,
  registry: EventTypeRegistry = DEFAULT_EVENT_TYPE_REGISTRY,
): void {
  registry.assertEventType(type);
}
