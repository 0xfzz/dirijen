/**
 * Broker request parameter parsing and address/root checks.
 */
import { channelAddress, isChannelAddress, participantAddress } from '../address.ts';
import type { CoordService } from '../service.ts';
import {
  type Address,
  type CoordCaps,
  CoordError,
  type CoordEvent,
  type CoordRunState,
  type CoordScope,
  type CostTier,
  isCatalogAuthor,
  type LeaseClaims,
  type MessageKind,
  type MessageStatus,
  type Participant,
  type ParticipantId,
  type ParticipantState,
} from '../types.ts';
import {
  parseCapsRecord,
  parseCoordScopeList,
  parseCostTier,
  parseMessageKind,
  parseMessageKindList,
  parseMessageStatusList,
  parseParticipantState,
  parseRunState,
} from '../validation/index.ts';
import { assertReadableRun } from './run-access.ts';

export function paramString(
  params: Record<string, unknown>,
  name: string,
  opts: { required: true; fallback?: string },
): string;
export function paramString(
  params: Record<string, unknown>,
  name: string,
  opts?: { required?: false; fallback?: string },
): string | undefined;
export function paramString(
  params: Record<string, unknown>,
  name: string,
  opts: { required?: boolean; fallback?: string } = {},
): string | undefined {
  const raw = params[name];
  if (raw === undefined) {
    if (opts.required === true) {
      throw new CoordError('INVALID_STATE', `missing '${name}'`);
    }
    return opts.fallback;
  }
  if (typeof raw !== 'string') {
    throw new CoordError('INVALID_STATE', `'${name}' must be a string`);
  }
  if (opts.required === true && raw.trim() === '') {
    throw new CoordError('INVALID_STATE', `'${name}' must not be empty`);
  }
  return raw;
}

export function paramBoolean(params: Record<string, unknown>, name: string): boolean | undefined {
  const raw = params[name];
  if (raw === undefined) return undefined;
  if (typeof raw === 'boolean') return raw;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new CoordError('INVALID_STATE', `'${name}' must be a boolean`);
}

export function paramNumber(params: Record<string, unknown>, name: string, opts: { required: true }): number;
export function paramNumber(
  params: Record<string, unknown>,
  name: string,
  opts?: { required?: false },
): number | undefined;
export function paramNumber(
  params: Record<string, unknown>,
  name: string,
  opts: { required?: boolean } = {},
): number | undefined {
  const raw = params[name];
  if (raw === undefined) {
    if (opts.required === true) {
      throw new CoordError('INVALID_STATE', `missing '${name}'`);
    }
    return undefined;
  }
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isFinite(value)) {
    throw new CoordError('INVALID_STATE', `'${name}' must be a finite number`);
  }
  return value;
}

export function paramStringArray(
  params: Record<string, unknown>,
  name: string,
): readonly string[] | undefined {
  const raw = params[name];
  if (raw === undefined) return undefined;
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '');
  }
  if (!Array.isArray(raw)) {
    throw new CoordError('INVALID_STATE', `'${name}' must be an array of strings`);
  }
  const items: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new CoordError('INVALID_STATE', `'${name}' must contain only strings`);
    }
    items.push(item);
  }
  return items;
}

export function paramRecord(
  params: Record<string, unknown>,
  name: string,
): Record<string, unknown> | undefined {
  const raw = params[name];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new CoordError('INVALID_STATE', `'${name}' must be an object`);
  }
  return raw as Record<string, unknown>;
}

export function parseCostTierParam(params: Record<string, unknown>, name: string): CostTier | undefined {
  const raw = paramString(params, name);
  if (raw === undefined) return undefined;
  const tier = parseCostTier(raw);
  if (tier === undefined) {
    throw new CoordError('INVALID_STATE', `'${name}' must be free|economy|standard|frontier`);
  }
  return tier;
}

export function parseScopesParam(
  params: Record<string, unknown>,
  name = 'scopes',
): readonly CoordScope[] | undefined {
  const raw = paramStringArray(params, name);
  return raw === undefined ? undefined : parseCoordScopeList(raw, name);
}

export function parseCapsParam(
  params: Record<string, unknown>,
  name = 'caps',
): Partial<CoordCaps> | undefined {
  const raw = paramRecord(params, name);
  return raw === undefined ? undefined : parseCapsRecord(raw);
}

export function parseRunStateParam(
  params: Record<string, unknown>,
  name = 'state',
): CoordRunState | undefined {
  const raw = paramString(params, name);
  if (raw === undefined) return undefined;
  const state = parseRunState(raw);
  if (state === undefined) {
    throw new CoordError('INVALID_STATE', `'${name}' must be active|completed|failed|cancelled`);
  }
  return state;
}

export function parseParticipantStateParam(
  params: Record<string, unknown>,
  name = 'state',
): ParticipantState | undefined {
  const raw = paramString(params, name);
  if (raw === undefined) return undefined;
  const state = parseParticipantState(raw);
  if (state === undefined) {
    throw new CoordError(
      'INVALID_STATE',
      `'${name}' must be queued|running|waiting|blocked|completed|failed|cancelled`,
    );
  }
  return state;
}

export function parseMessageKindParam(
  params: Record<string, unknown>,
  name = 'kind',
  fallback?: MessageKind,
): MessageKind | undefined {
  const raw = paramString(params, name);
  if (raw === undefined) return fallback;
  const kind = parseMessageKind(raw);
  if (kind === undefined) {
    throw new CoordError(
      'INVALID_STATE',
      `'${name}' must be instruction|question|answer|progress|report|escalation|notice`,
    );
  }
  return kind;
}

export function parseMessageKindsParam(
  params: Record<string, unknown>,
  name = 'kind',
): readonly MessageKind[] | undefined {
  const raw = paramStringArray(params, name);
  return raw === undefined ? undefined : parseMessageKindList(raw, name);
}

export function parseMessageStatusesParam(
  params: Record<string, unknown>,
  name = 'status',
): readonly MessageStatus[] | undefined {
  const raw = paramStringArray(params, name);
  return raw === undefined ? undefined : parseMessageStatusList(raw, name);
}

export function parseAddress(raw: string, label: string): Address {
  const trimmed = raw.trim();
  if (trimmed.startsWith('channel:')) {
    try {
      return channelAddress(trimmed);
    } catch {
      throw new CoordError('INVALID_STATE', `invalid channel address '${trimmed}'`);
    }
  }
  if (!trimmed.startsWith('agent:')) {
    throw new CoordError(
      'INVALID_STATE',
      `'${label}' must be an agent or channel address`,
      undefined,
      `Pass '${label}' as a participant name or id, 'parent', 'agent:<id>' or 'channel:<name>'.`,
    );
  }
  return trimmed as Address;
}

export function actorAddress(claims: LeaseClaims): Address {
  return participantAddress(claims.subjectId);
}

export function resolveRecipient(
  params: Record<string, unknown>,
  claims: LeaseClaims,
  service: CoordService,
): Address {
  const raw = paramString(params, 'to', { required: true });
  const trimmed = raw.trim();
  if (trimmed === 'parent') {
    if (claims.parentId === null) {
      throw new CoordError('PARTICIPANT_NOT_FOUND', 'caller has no parent to address');
    }
    return participantAddress(claims.parentId);
  }
  if (trimmed.startsWith('channel:')) {
    return parseAddress(trimmed, 'to');
  }
  if (trimmed.startsWith('agent:')) {
    return trimmed as Address;
  }
  const byName = service.store.getParticipantByName(claims.rootId, trimmed);
  if (byName !== null) return byName.address;
  const byId = service.store.getParticipant(trimmed as ParticipantId);
  if (byId !== null) return byId.address;
  return parseAddress(trimmed, 'to');
}

export function assertSameRoot(
  claims: LeaseClaims,
  address: Address,
  service: CoordService,
): Participant | null {
  if (isChannelAddress(address)) {
    return null;
  }
  const target = service.store.getParticipantByAddress(address);
  if (target === null) {
    throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant at '${address}'`);
  }
  if (claims.kind !== 'coordinator' && target.rootId !== claims.rootId) {
    throw new CoordError('UNAUTHORISED', 'cannot address a participant outside your root');
  }
  return target;
}

export function coercedInboxTo(params: Record<string, unknown>, claims: LeaseClaims): Address {
  const requested = paramString(params, 'to');
  const self = actorAddress(claims);
  if (requested === undefined) return self;
  const parsed = parseAddress(requested, 'to');
  if (isChannelAddress(parsed)) {
    return parsed;
  }
  if (claims.kind !== 'coordinator' && parsed !== self) {
    throw new CoordError('UNAUTHORISED', 'participants may only inspect their own inbox or root channels');
  }
  return parsed;
}

export function resolvedRootId(
  params: Record<string, unknown>,
  claims: LeaseClaims,
): ParticipantId | undefined {
  if (claims.kind !== 'coordinator') return claims.rootId;
  const explicit = paramString(params, 'rootId');
  return explicit !== undefined ? (explicit as ParticipantId) : undefined;
}

/** The run the caller asked to read, after checking it may; `undefined` when none was named. */
export function namedRootId(
  params: Record<string, unknown>,
  claims: LeaseClaims,
  service: CoordService,
): ParticipantId | undefined {
  const explicit = resolvedRootId(params, claims);
  if (explicit !== undefined) assertReadableRun(service, claims, explicit);
  return explicit;
}

/**
 * The run a status read covers. A person's host token (the catalog author) may read every
 * run; an agent that names none reads its own.
 */
export function statusRootId(
  params: Record<string, unknown>,
  claims: LeaseClaims,
  service: CoordService,
): ParticipantId | undefined {
  const named = namedRootId(params, claims, service);
  return named !== undefined || isCatalogAuthor(claims.scopes) ? named : claims.rootId;
}

/**
 * The run a journal read covers. Like a status read, except that an agent naming
 * participants of one other run follows them there: the journal returns only their events.
 */
export function journalRootId(
  params: Record<string, unknown>,
  claims: LeaseClaims,
  service: CoordService,
): ParticipantId | undefined {
  const named = namedRootId(params, claims, service);
  if (named !== undefined || isCatalogAuthor(claims.scopes)) return named;
  const subjects = [
    ...(paramStringArray(params, 'subjectIds') ?? []),
    paramString(params, 'subjectId') ?? '',
  ].filter((subject) => subject !== '');
  const roots = new Set(subjects.map((id) => service.store.getParticipant(id as ParticipantId)?.rootId));
  const [only] = roots;
  return roots.size === 1 && only !== undefined ? only : claims.rootId;
}

export function observeReturnedEvents(
  service: CoordService,
  claims: LeaseClaims,
  events: readonly CoordEvent[],
): void {
  if (events.length === 0) return;
  service.markObserved(
    claims.subjectId,
    events.map((event) => event.seq),
  );
}

export async function resolveTargetParticipant(
  params: Record<string, unknown>,
  claims: LeaseClaims,
  service: CoordService,
): Promise<Participant> {
  const idOrName = paramString(params, 'participantId') ?? paramString(params, 'id');
  if (idOrName === undefined) {
    throw new CoordError('INVALID_STATE', "missing 'participantId'");
  }
  const found = await service.participants.resolve(idOrName, claims.rootId);
  if (found === null) {
    throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${idOrName}'`);
  }
  if (claims.kind !== 'coordinator' && found.rootId !== claims.rootId) {
    throw new CoordError('UNAUTHORISED', 'cannot access participant outside your root');
  }
  return found;
}
