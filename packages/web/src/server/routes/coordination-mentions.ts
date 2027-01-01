/**
 * Pure composer delegation mention compilation for the prompt pipeline.
 *
 * Delegation mentions are intent, not mutations: the web server never spawns or
 * attaches agents. It validates option shapes, renders the canonical
 * `<dirijen_coordination_mentions>` template block into outbound context, and (only)
 * bootstraps the origin coordinator's root/env so the coordinator agent can run
 * `dirijen agent ...` itself per the `dirijen-agent` skill.
 */

import type { CoordService } from '@dirijen/coordination';
import { isRecord, type Session } from '@dirijen/protocol';
import {
  type AgentAttachOptions,
  type AgentCostTier,
  type AgentSpawnOptions,
  AUTO_SETTLE_MODES,
  COST_TIERS,
  type CoordinationMentionTemplateEntry,
  coordinationMentionTemplateEntryOfReference,
  type MessageCoordinationTarget,
  renderCoordinationMentionBlock,
  WORKSPACE_MODES,
} from '@dirijen/web-sdk';
import * as v from 'valibot';
import { HttpError } from '../http.ts';

export interface AgentAttachOptionsInput {
  readonly role?: string;
  readonly name?: string;
  readonly autoSettle?: 'on_turn_end' | 'explicit_only';
}

export interface AgentSpawnOptionsInput extends AgentAttachOptionsInput {
  readonly workspaceMode?: 'shared' | 'isolated' | 'readonly';
  readonly baseRef?: string;
  readonly fromParticipantId?: string;
  readonly dependsOn?: readonly string[];
  readonly includeDirty?: boolean;
  readonly effort?: string;
  readonly permissionMode?: string;
  readonly maxCostTier?: AgentCostTier;
}

export interface ParsedCoordinationTarget {
  readonly referenceId: string;
  readonly kind: 'agent-session' | 'agent-profile';
  readonly label: string;
  readonly name: string;
  readonly token: string;
  readonly serialized: string;
  readonly path: string;
  readonly sessionId?: string;
  /** The agent writes this chat's task itself and hands it over; see `delegation-handover.ts`. */
  readonly handOver?: boolean;
  readonly includeContext?: boolean;
  readonly profileId?: string;
  readonly adapterId?: string;
  readonly model?: string | null;
  readonly costTier?: AgentCostTier;
  readonly agentOptions: AgentAttachOptionsInput | AgentSpawnOptionsInput;
}

export interface SplitPromptReferences {
  readonly contextReferences: readonly Record<string, unknown>[];
  readonly targetReferences: readonly ParsedCoordinationTarget[];
}

export interface CompiledCoordinationMentions {
  readonly targets: readonly MessageCoordinationTarget[];
  readonly mentionBlock: string;
  readonly text: string;
  readonly syntheticText: boolean;
}

export interface CompileCoordinationMentionsInput {
  readonly service: CoordService;
  readonly originSession: Session;
  readonly targets: readonly ParsedCoordinationTarget[];
  /** User prose after `session.beforePrompt` rewriting (tokens still inline). */
  readonly proseText: string;
}

function invalid(message: string): never {
  throw new HttpError(400, 'INVALID_BODY', message);
}

const optionalTrimmedString = v.optional(
  v.pipe(
    v.string(),
    v.transform((value) => value.trim()),
    v.transform((value) => (value === '' ? undefined : value)),
  ),
);

const optionalUniqueStrings = v.optional(
  v.pipe(
    v.array(v.string()),
    v.transform((items) => {
      const cleaned = items
        .map((item) => item.trim())
        .filter((item, index, arr) => item !== '' && arr.indexOf(item) === index);
      return cleaned.length > 0 ? cleaned : undefined;
    }),
  ),
);

const attachOptionsSchema = v.strictObject({
  role: optionalTrimmedString,
  name: optionalTrimmedString,
  autoSettle: v.optional(v.picklist(AUTO_SETTLE_MODES)),
});

const spawnOptionsSchema = v.strictObject({
  role: optionalTrimmedString,
  name: optionalTrimmedString,
  autoSettle: v.optional(v.picklist(AUTO_SETTLE_MODES)),
  workspaceMode: v.optional(v.picklist(WORKSPACE_MODES)),
  baseRef: optionalTrimmedString,
  fromParticipantId: optionalTrimmedString,
  dependsOn: optionalUniqueStrings,
  includeDirty: v.optional(v.boolean()),
  effort: optionalTrimmedString,
  permissionMode: optionalTrimmedString,
  maxCostTier: v.optional(v.picklist(COST_TIERS)),
});

const trimmedField = v.pipe(
  v.string(),
  v.transform((value) => value.trim()),
);
const optionalTrimmedField = v.optional(
  v.pipe(
    trimmedField,
    v.transform((value) => (value === '' ? undefined : value)),
  ),
);
const requiredTrimmedField = (message: string) =>
  v.pipe(
    trimmedField,
    v.check((value) => value !== '', message),
  );

const targetBaseFields = {
  name: optionalTrimmedField,
  id: optionalTrimmedField,
  token: v.optional(v.string()),
  adapterId: optionalTrimmedField,
  agentOptions: v.optional(v.unknown()),
};

const agentSessionTargetSchema = v.object({
  ...targetBaseFields,
  kind: v.literal('agent-session'),
  sessionId: requiredTrimmedField("agent-session reference requires a non-empty 'sessionId'"),
  data: v.optional(v.unknown()),
});

const agentProfileTargetSchema = v.object({
  ...targetBaseFields,
  kind: v.literal('agent-profile'),
  profileId: requiredTrimmedField("agent-profile reference requires a non-empty 'profileId'"),
  model: v.optional(
    v.union([v.string(), v.null()], "agent-profile reference 'model' must be a string or null"),
  ),
  costTier: v.optional(
    v.picklist(COST_TIERS, "agent-profile reference 'costTier' must be free|economy|standard|frontier"),
  ),
});

const targetReferenceSchema = v.union([agentSessionTargetSchema, agentProfileTargetSchema]);

function optionsIssueMessage(label: string, issue: v.BaseIssue<unknown>): string {
  const base = `${label}.agentOptions`;
  const key = issue.path?.[0]?.key;
  if (key === undefined) return `${base} must be an object`;
  switch (String(key)) {
    case 'autoSettle':
      return `${base}.autoSettle must be on_turn_end or explicit_only`;
    case 'workspaceMode':
      return `${base}.workspaceMode must be shared, isolated, or readonly`;
    case 'includeDirty':
      return `${base}.includeDirty must be a boolean`;
    case 'maxCostTier':
      return `${base}.maxCostTier must be free|economy|standard|frontier`;
    case 'dependsOn':
      return `${base}.dependsOn must be an array of strings`;
    default:
      return issue.type === 'strict_object'
        ? `${base}.${String(key)} is not supported`
        : `${base}.${String(key)} must be a string`;
  }
}

function withoutUndefinedValues<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

function parseAttachOptions(raw: unknown, label: string): AgentAttachOptionsInput {
  if (raw === undefined) return {};
  if (!isRecord(raw)) invalid(`${label}.agentOptions must be an object`);
  const parsed = v.safeParse(attachOptionsSchema, withoutUndefinedValues(raw));
  if (!parsed.success) invalid(optionsIssueMessage(label, parsed.issues[0]));
  return withoutUndefinedValues(parsed.output) as AgentAttachOptionsInput;
}

function parseSpawnOptions(raw: unknown, label: string): AgentSpawnOptionsInput {
  if (raw === undefined) return {};
  if (!isRecord(raw)) invalid(`${label}.agentOptions must be an object`);
  const parsed = v.safeParse(spawnOptionsSchema, withoutUndefinedValues(raw));
  if (!parsed.success) invalid(optionsIssueMessage(label, parsed.issues[0]));
  return withoutUndefinedValues(parsed.output) as AgentSpawnOptionsInput;
}

function handOverFields(data: unknown): Pick<ParsedCoordinationTarget, 'handOver' | 'includeContext'> {
  if (!isRecord(data) || data['handOver'] !== true) return {};
  return { handOver: true, includeContext: data['includeContext'] === true };
}

function parseTargetReference(raw: Record<string, unknown>): ParsedCoordinationTarget | null {
  const kindRaw = raw['kind'];
  if (kindRaw !== 'agent-session' && kindRaw !== 'agent-profile') return null;
  const parsed = v.safeParse(targetReferenceSchema, raw);
  if (!parsed.success) invalid(parsed.issues[0]?.message ?? 'invalid delegation reference');
  const reference = parsed.output;
  const labelRaw = reference.name ?? '';
  const rawId = reference.id ?? '';
  const rawToken = reference.token ?? '';
  if (reference.kind === 'agent-session') {
    const label = labelRaw || reference.sessionId;
    const referenceId = rawId || `agent-session:${reference.sessionId}`;
    return {
      referenceId,
      kind: 'agent-session',
      label,
      name: label,
      token: rawToken || `@agent:${label.replace(/\s+/g, '-')}`,
      serialized: label,
      path: reference.sessionId,
      sessionId: reference.sessionId,
      ...handOverFields(reference.data),
      ...(reference.adapterId !== undefined ? { adapterId: reference.adapterId } : {}),
      agentOptions: parseAttachOptions(reference.agentOptions, 'agent-session'),
    };
  }
  const label = labelRaw || reference.profileId;
  const referenceId = rawId || `agent-profile:${reference.profileId}`;
  return {
    referenceId,
    kind: 'agent-profile',
    label,
    name: label,
    token: rawToken || `@spawn:${reference.profileId}`,
    serialized: label,
    path: reference.profileId,
    profileId: reference.profileId,
    ...(reference.adapterId !== undefined ? { adapterId: reference.adapterId } : {}),
    ...(reference.model !== undefined ? { model: reference.model } : {}),
    ...(reference.costTier !== undefined ? { costTier: reference.costTier } : {}),
    agentOptions: parseSpawnOptions(reference.agentOptions, 'agent-profile'),
  };
}

/** Split references into existing context refs and validated delegation mentions. */
export function splitPromptReferences(
  references: readonly Record<string, unknown>[] | undefined,
): SplitPromptReferences {
  const contextReferences: Record<string, unknown>[] = [];
  const targetReferences: ParsedCoordinationTarget[] = [];
  for (const raw of references ?? []) {
    if (raw['kind'] === 'agent-session' || raw['kind'] === 'agent-profile') {
      const parsed = parseTargetReference(raw);
      if (parsed !== null) targetReferences.push(parsed);
      continue;
    }
    contextReferences.push(raw);
  }
  return { contextReferences, targetReferences };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replace inline `@spawn:` / `@agent:` tokens with each target's readable label. */
export function replaceMentionTokensWithLabels(
  text: string,
  targets: readonly Pick<ParsedCoordinationTarget, 'token' | 'label'>[],
): string {
  let prose = text;
  for (const target of targets) {
    if (target.token.trim() === '') continue;
    const pattern = new RegExp(`(?<![\\w@])(?:${escapeRegex(target.token)})(?![\\w:-])`, 'g');
    prose = prose.replace(pattern, target.label);
  }
  return prose.replace(/[ \t]{2,}/g, ' ').trim();
}

function hasOptionKeys(options: AgentAttachOptionsInput | AgentSpawnOptionsInput): boolean {
  return Object.values(options).some((value) => value !== undefined);
}

export function toMessageTarget(target: ParsedCoordinationTarget): MessageCoordinationTarget {
  const options = target.agentOptions;
  const name = options.name?.trim() || target.name || target.label;
  const role = options.role?.trim() || (target.kind === 'agent-session' ? 'peer' : target.label);
  const spawn = target.kind === 'agent-profile' ? (options as AgentSpawnOptionsInput) : undefined;
  const cleanedOptions: AgentAttachOptions | AgentSpawnOptions | undefined = hasOptionKeys(options)
    ? options
    : undefined;
  return {
    referenceId: target.referenceId,
    kind: target.kind,
    label: target.label,
    name,
    ...(role !== '' ? { role } : {}),
    ...(target.kind === 'agent-session' && target.sessionId !== undefined
      ? { sessionId: target.sessionId }
      : {}),
    ...(target.kind === 'agent-profile' && target.profileId !== undefined
      ? { profileId: target.profileId }
      : {}),
    ...(target.adapterId !== undefined ? { adapterId: target.adapterId } : {}),
    ...(target.model !== undefined ? { model: target.model } : {}),
    ...(target.costTier !== undefined ? { costTier: target.costTier } : {}),
    ...(spawn?.workspaceMode !== undefined ? { workspaceMode: spawn.workspaceMode } : {}),
    ...(cleanedOptions !== undefined ? { agentOptions: cleanedOptions } : {}),
  };
}

/** Render the canonical tag-wrapped mention block for parsed targets. */
export function renderParsedMentionBlock(targets: readonly ParsedCoordinationTarget[]): string {
  const entries = targets
    .map((target) =>
      coordinationMentionTemplateEntryOfReference({
        id: target.referenceId,
        kind: target.kind,
        name: target.name || target.label,
        sessionId: target.sessionId,
        profileId: target.profileId,
        adapterId: target.adapterId,
        model: target.model,
        costTier: target.costTier,
        agentOptions: target.agentOptions,
      }),
    )
    .filter((entry): entry is CoordinationMentionTemplateEntry => entry !== null);
  return renderCoordinationMentionBlock(entries);
}

/**
 * Compile mention references for a prompt: bootstrap origin coordinator env
 * only, then render the skill-mediated block. Never spawns or attaches targets.
 */
export async function compileCoordinationMentions(
  input: CompileCoordinationMentionsInput,
): Promise<CompiledCoordinationMentions> {
  const { service, originSession, targets, proseText } = input;
  if (targets.length === 0) {
    return { targets: [], mentionBlock: '', text: proseText, syntheticText: false };
  }

  // Host identity/env bootstrap only: the coordinator agent needs CLI env to
  // execute the mention block via the dirijen-agent skill. No target is
  // touched here, and busy handles fail closed inside ensureOriginRun.
  await service.ensureOriginRun({
    sessionId: originSession.id,
    cwd: originSession.cwd,
  });

  const mentionBlock = renderParsedMentionBlock(targets);
  let proseWithoutTokens = proseText;
  for (const target of targets) {
    if (target.token.trim() === '') continue;
    const pattern = new RegExp(`(?<![\\w@])(?:${escapeRegex(target.token)})(?![\\w:-])`, 'g');
    proseWithoutTokens = proseWithoutTokens.replace(pattern, '');
  }
  const syntheticText = proseWithoutTokens.replace(/[\s,.;:!?-]+/g, '') === '';
  const replaced = replaceMentionTokensWithLabels(proseText, targets);
  return {
    targets: targets.map(toMessageTarget),
    mentionBlock,
    text: syntheticText ? 'See delegation mentions.' : replaced,
    syntheticText,
  };
}
