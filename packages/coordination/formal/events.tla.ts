/**
 * DIRECT — exercises the journal event-type vocabulary, registry extension
 * seam, and admission guard in `packages/coordination/src/events.ts`
 * (`COORD_CORE_EVENTS`, `COORD_ASK_EVENT_TYPES`, `EventTypeRegistry`,
 * `registerCore`/`registerNamespace`, `isCoreEventType`,
 * `isRecipeEventType`, `assertEventType`).
 *
 * State: `probe` selects one event type string to classify.
 * Bounds: 23 canonical core events, 10 recipe/invalid probes, plus direct
 * registry-extension checks for a custom namespace (`plugin.*`) and custom
 * core event registered on a fresh seeded registry.
 * Properties: the default core vocabulary is exact and duplicate-free; recipe
 * event types require at least one character after `recipe.`; probing
 * classifies via the real predicate without drifting from the vocabulary;
 * `assertEventType` accepts exactly core/recipe events and throws
 * `INVALID_STATE` for blank, padded, or unknown types; the default registry
 * stays backward compatible while an injected registry accepts a custom
 * namespace/core event and rejects unknown/padded namespace events with
 * `INVALID_STATE`.
 * Exclusions: journal persistence/retention (`store-events.tla.ts`), SQL
 * emission ordering, caller-side recipe event naming conventions.
 * @covers packages/coordination/src/events.ts
 */
import {
  assertEventType,
  COORD_ASK_EVENT_TYPES,
  COORD_CORE_EVENTS,
  type CoordCoreEventType,
  createEventTypeRegistry,
  DEFAULT_EVENT_TYPE_REGISTRY,
  EventTypeRegistry,
  isCoreEventType,
  isRecipeEventType,
} from '../src/events.ts';
import { CoordError } from '../src/types.ts';

const EXPECTED_CORE: readonly CoordCoreEventType[] = [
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
];

type Probe =
  | 'run.created'
  | 'attention.resolved'
  | 'recipe.council.started'
  | 'recipe.x'
  | 'recipe.'
  | 'recipe'
  | 'recipe.x.y'
  | 'next'
  | ''
  | ' run.created'
  | 'unknown.event';

let probe: Probe = 'run.created';

export const chooseProbe = (next: Probe) => {
  probe = next;
};

const sameList = (left: readonly string[], right: readonly string[]): boolean => {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
};

const unique = (items: readonly string[]): boolean => {
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (items[i] === items[j]) return false;
    }
  }
  return true;
};

const expectedAccepted = (type: string): boolean =>
  (EXPECTED_CORE as readonly string[]).includes(type) ||
  (type.startsWith('recipe.') && type.length > 'recipe.'.length);

const expectedCore = (type: string): boolean => (EXPECTED_CORE as readonly string[]).includes(type);
const expectedRecipe = (type: string): boolean =>
  type.startsWith('recipe.') && type.length > 'recipe.'.length;

const probeAccepted = (): boolean => {
  try {
    assertEventType(probe);
    return true;
  } catch {
    return false;
  }
};

export const coreVocabularyIsExactAndUnique = () =>
  sameList(COORD_CORE_EVENTS, EXPECTED_CORE) &&
  unique(COORD_CORE_EVENTS) &&
  sameList(COORD_ASK_EVENT_TYPES, ['message.question', 'attention.escalated']) &&
  expectedCore(COORD_ASK_EVENT_TYPES[0]) &&
  expectedCore(COORD_ASK_EVENT_TYPES[1]);

export const probeCoreClassificationMatchesVocabulary = () => isCoreEventType(probe) === expectedCore(probe);

export const probeRecipeClassificationMatchesPrefixRule = () =>
  isRecipeEventType(probe) === expectedRecipe(probe);

export const probeAdmissionMatchesVocabulary = () => probeAccepted() === expectedAccepted(probe);

export const assertEventTypeRejectsUnknownWithInvalidState = () => {
  if (expectedAccepted(probe)) return true;
  try {
    assertEventType(probe);
    return false;
  } catch (error) {
    return error instanceof CoordError && error.code === 'INVALID_STATE';
  }
};

export const recipePrefixRequiresNonEmptySuffix = () =>
  !isRecipeEventType('recipe.') &&
  !isRecipeEventType('recipe') &&
  isRecipeEventType('recipe.a') &&
  isRecipeEventType('recipe.a.b') &&
  !isCoreEventType('recipe.a');

const customRegistry = createEventTypeRegistry();
customRegistry.registerNamespace('plugin').registerCore('plugin.core.tick');

const registryAccepts = (registry: EventTypeRegistry, type: string): boolean => {
  try {
    registry.assertEventType(type);
    return true;
  } catch {
    return false;
  }
};

const registryRejectsInvalidState = (registry: EventTypeRegistry, type: string): boolean => {
  try {
    registry.assertEventType(type);
    return false;
  } catch (error) {
    return error instanceof CoordError && error.code === 'INVALID_STATE';
  }
};

export const registryExtensionAcceptsCustomNamespaceAndCore = () =>
  customRegistry.isNamespacedEventType('plugin.done') &&
  customRegistry.isCoreEventType('plugin.core.tick') &&
  !customRegistry.isCoreEventType('plugin.done') &&
  !customRegistry.isNamespacedEventType('plugin.') &&
  registryAccepts(customRegistry, 'plugin.done') &&
  registryAccepts(customRegistry, 'plugin.core.tick') &&
  registryAccepts(customRegistry, 'run.created') &&
  registryAccepts(customRegistry, 'recipe.demo.step') &&
  registryRejectsInvalidState(customRegistry, 'other.done') &&
  registryRejectsInvalidState(customRegistry, 'plugin.') &&
  !DEFAULT_EVENT_TYPE_REGISTRY.isNamespacedEventType('plugin.done') &&
  DEFAULT_EVENT_TYPE_REGISTRY.isNamespacedEventType('recipe.demo.step');

export const registryRejectsInvalidNamespaceRegistration = () => {
  try {
    new EventTypeRegistry().registerNamespace('bad namespace');
    return false;
  } catch (error) {
    return error instanceof CoordError && error.code === 'INVALID_STATE';
  }
};
