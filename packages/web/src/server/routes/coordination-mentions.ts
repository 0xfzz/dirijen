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
import type { Session } from '@dirijen/protocol';
import {
  type AgentAttachOptions,
  type AgentCostTier,
  type AgentSpawnOptions,
  type CoordinationMentionTemplateEntry,
  coordinationMentionTemplateEntryOfReference,
  type MessageCoordinationTarget,
  renderCoordinationMentionBlock,
} from '@dirijen/web-sdk';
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

const COST_TIERS: ReadonlySet<string> = new Set(['free', 'economy', 'standard', 'frontier']);
const ATTACH_OPTION_KEYS: ReadonlySet<string> = new Set(['role', 'name', 'autoSettle']);
const SPAWN_OPTION_KEYS: ReadonlySet<string> = new Set([
  'role',
  'name',
  'autoSettle',
  'workspaceMode',
  'baseRef',
  'fromParticipantId',
  'dependsOn',
  'includeDirty',
  'effort',
  'permissionMode',
  'maxCostTier',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new HttpError(400, 'INVALID_BODY', message);
}

function optionalString(record: Record<string, unknown>, key: string, label: string): string | undefined {
  const raw = record[key];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') invalid(`${label}.${key} must be a string`);
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

function parseAttachOptions(raw: unknown, label: string): AgentAttachOptionsInput {
  if (raw === undefined) return {};
  if (!isRecord(raw)) invalid(`${label}.agentOptions must be an object`);
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined && !ATTACH_OPTION_KEYS.has(key)) {
      invalid(`${label}.agentOptions.${key} is not supported`);
    }
  }
  const role = optionalString(raw, 'role', `${label}.agentOptions`);
  const name = optionalString(raw, 'name', `${label}.agentOptions`);
  const autoSettleRaw = raw['autoSettle'];
  let autoSettle: 'on_turn_end' | 'explicit_only' | undefined;
  if (autoSettleRaw !== undefined) {
    if (autoSettleRaw !== 'on_turn_end' && autoSettleRaw !== 'explicit_only') {
      invalid(`${label}.agentOptions.autoSettle must be on_turn_end or explicit_only`);
    }
    autoSettle = autoSettleRaw;
  }
  return {
    ...(role !== undefined ? { role } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(autoSettle !== undefined ? { autoSettle } : {}),
  };
}

function parseSpawnOptions(raw: unknown, label: string): AgentSpawnOptionsInput {
  if (raw === undefined) return {};
  if (!isRecord(raw)) invalid(`${label}.agentOptions must be an object`);
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined && !SPAWN_OPTION_KEYS.has(key)) {
      invalid(`${label}.agentOptions.${key} is not supported`);
    }
  }
  const role = optionalString(raw, 'role', `${label}.agentOptions`);
  const name = optionalString(raw, 'name', `${label}.agentOptions`);
  const effort = optionalString(raw, 'effort', `${label}.agentOptions`);
  const permissionMode = optionalString(raw, 'permissionMode', `${label}.agentOptions`);
  const baseRef = optionalString(raw, 'baseRef', `${label}.agentOptions`);
  const fromParticipantId = optionalString(raw, 'fromParticipantId', `${label}.agentOptions`);
  const dependsOnRaw = raw['dependsOn'];
  let dependsOn: readonly string[] | undefined;
  if (dependsOnRaw !== undefined) {
    if (!Array.isArray(dependsOnRaw) || !dependsOnRaw.every((item) => typeof item === 'string')) {
      invalid(`${label}.agentOptions.dependsOn must be an array of strings`);
    }
    const cleaned = dependsOnRaw
      .map((item) => item.trim())
      .filter((item, index, arr) => item !== '' && arr.indexOf(item) === index);
    if (cleaned.length > 0) dependsOn = cleaned;
  }
  const workspaceRaw = raw['workspaceMode'];
  let workspaceMode: 'shared' | 'isolated' | 'readonly' | undefined;
  if (workspaceRaw !== undefined) {
    if (workspaceRaw !== 'shared' && workspaceRaw !== 'isolated' && workspaceRaw !== 'readonly') {
      invalid(`${label}.agentOptions.workspaceMode must be shared, isolated, or readonly`);
    }
    workspaceMode = workspaceRaw;
  }
  const includeDirtyRaw = raw['includeDirty'];
  if (includeDirtyRaw !== undefined && typeof includeDirtyRaw !== 'boolean') {
    invalid(`${label}.agentOptions.includeDirty must be a boolean`);
  }
  const autoSettleRaw = raw['autoSettle'];
  let autoSettle: 'on_turn_end' | 'explicit_only' | undefined;
  if (autoSettleRaw !== undefined) {
    if (autoSettleRaw !== 'on_turn_end' && autoSettleRaw !== 'explicit_only') {
      invalid(`${label}.agentOptions.autoSettle must be on_turn_end or explicit_only`);
    }
    autoSettle = autoSettleRaw;
  }
  const maxCostRaw = raw['maxCostTier'];
  let maxCostTier: AgentCostTier | undefined;
  if (maxCostRaw !== undefined) {
    if (typeof maxCostRaw !== 'string' || !COST_TIERS.has(maxCostRaw)) {
      invalid(`${label}.agentOptions.maxCostTier must be free|economy|standard|frontier`);
    }
    maxCostTier = maxCostRaw as AgentCostTier;
  }
  return {
    ...(role !== undefined ? { role } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(workspaceMode !== undefined ? { workspaceMode } : {}),
    ...(baseRef !== undefined ? { baseRef } : {}),
    ...(fromParticipantId !== undefined ? { fromParticipantId } : {}),
    ...(dependsOn !== undefined ? { dependsOn } : {}),
    ...(typeof includeDirtyRaw === 'boolean' ? { includeDirty: includeDirtyRaw } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    ...(maxCostTier !== undefined ? { maxCostTier } : {}),
    ...(autoSettle !== undefined ? { autoSettle } : {}),
  };
}

function parseTargetReference(raw: Record<string, unknown>): ParsedCoordinationTarget | null {
  const kindRaw = raw['kind'];
  if (kindRaw !== 'agent-session' && kindRaw !== 'agent-profile') return null;
  const labelRaw = typeof raw['name'] === 'string' && raw['name'].trim() !== '' ? raw['name'].trim() : '';
  const rawId = typeof raw['id'] === 'string' && raw['id'].trim() !== '' ? raw['id'].trim() : '';
  const rawToken = typeof raw['token'] === 'string' ? raw['token'] : '';
  if (kindRaw === 'agent-session') {
    const sessionId = typeof raw['sessionId'] === 'string' ? raw['sessionId'].trim() : '';
    if (sessionId === '') invalid("agent-session reference requires a non-empty 'sessionId'");
    const label = labelRaw || sessionId;
    const referenceId = rawId || `agent-session:${sessionId}`;
    const adapterId =
      typeof raw['adapterId'] === 'string' && raw['adapterId'].trim() !== ''
        ? raw['adapterId'].trim()
        : undefined;
    return {
      referenceId,
      kind: 'agent-session',
      label,
      name: label,
      token: rawToken || `@agent:${label.replace(/\s+/g, '-')}`,
      serialized: label,
      path: sessionId,
      sessionId,
      ...(adapterId !== undefined ? { adapterId } : {}),
      agentOptions: parseAttachOptions(raw['agentOptions'], 'agent-session'),
    };
  }
  const profileId = typeof raw['profileId'] === 'string' ? raw['profileId'].trim() : '';
  if (profileId === '') invalid("agent-profile reference requires a non-empty 'profileId'");
  const label = labelRaw || profileId;
  const referenceId = rawId || `agent-profile:${profileId}`;
  const adapterId =
    typeof raw['adapterId'] === 'string' && raw['adapterId'].trim() !== ''
      ? raw['adapterId'].trim()
      : undefined;
  const modelRaw = raw['model'];
  if (modelRaw !== undefined && modelRaw !== null && typeof modelRaw !== 'string') {
    invalid("agent-profile reference 'model' must be a string or null");
  }
  const model = typeof modelRaw === 'string' ? modelRaw : modelRaw === null ? null : undefined;
  const costRaw = raw['costTier'];
  let costTier: AgentCostTier | undefined;
  if (costRaw !== undefined) {
    if (typeof costRaw !== 'string' || !COST_TIERS.has(costRaw)) {
      invalid("agent-profile reference 'costTier' must be free|economy|standard|frontier");
    }
    costTier = costRaw as AgentCostTier;
  }
  return {
    referenceId,
    kind: 'agent-profile',
    label,
    name: label,
    token: rawToken || `@spawn:${profileId}`,
    serialized: label,
    path: profileId,
    profileId,
    ...(adapterId !== undefined ? { adapterId } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(costTier !== undefined ? { costTier } : {}),
    agentOptions: parseSpawnOptions(raw['agentOptions'], 'agent-profile'),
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

function toMessageTarget(target: ParsedCoordinationTarget): MessageCoordinationTarget {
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
