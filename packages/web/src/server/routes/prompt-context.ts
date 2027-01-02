/**
 * Shared prompt/steer context preparation: server-resolved `@session:` references
 * become explicit runtime context refs, and per-request recall overrides are
 * validated into the protocol's `PromptRecallOption` shape.
 */

import { basename } from 'node:path';
import type { CoordService } from '@dirijen/coordination';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import type { Dirijen, PromptContextReference, PromptOpts, Session } from '@dirijen/protocol';
import { createDirijenBlockPrompt, createDirijenCustomBlock } from '@dirijen/runtime';
import {
  formatPromptReferencesContext,
  isRecord,
  type MessagePromptReference,
  type MessageSessionMention,
  orderPromptReferences,
  type PromptReference,
  parsePromptReferenceWire,
  recoverPromptReferencesFromText,
  relativeReferencePath,
} from '@dirijen/web-sdk';
import type { ServerHookPipeline } from '@dirijen/web-sdk/server';
import * as v from 'valibot';
import type { PluginAgentToolDispatcher } from '../agent-tools/plugin-dispatch-types.ts';
import type { PluginGrantRollback } from '../agent-tools/plugin-execution-grants.ts';
import type { ClientState } from '../client-state.ts';
import { type HandOverContext, prepareHandOver } from '../coordination/delegation-handover.ts';
import { attachmentDiskPath } from '../files/attachments.ts';
import { HttpError } from '../http.ts';
import { recallTuningFromUnknown } from '../state/recall-config.ts';
import { splitPromptReferences } from './coordination-mentions.ts';
import { runBeforeHook } from './hook-seams.ts';
import { compilePluginMentions, type PluginGrantPlacement } from './mentions/plugin-mentions.ts';
import { compileRecipeMentions } from './mentions/recipe-mentions.ts';
import { reconcileRecipeReferences } from './mentions/recipe-reference-reconcile.ts';
import { compileTargetMentions } from './mentions/target-mentions.ts';

/**
 * Default new or imported sessions to `'bypass'` when the adapter declares it,
 * so harnesses do not stall on repetitive tool permission prompts by default.
 */
const requiredTrimmedString = v.pipe(
  v.string(),
  v.transform((value) => value.trim()),
  v.check((value) => value !== ''),
);

const lenientString = v.pipe(
  v.unknown(),
  v.transform((value) => (typeof value === 'string' ? value : undefined)),
);

const lenientTrimmedString = v.pipe(
  v.unknown(),
  v.transform((value) => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }),
);

const sessionReferenceSchema = v.object({
  kind: v.literal('session'),
  sessionId: requiredTrimmedString,
  token: v.optional(lenientString),
  serialized: v.optional(lenientString),
  adapterId: v.optional(lenientTrimmedString),
  name: v.optional(lenientTrimmedString),
});

const nativeRefFieldsSchema = v.object({
  nativeId: v.optional(lenientTrimmedString),
  cwd: v.optional(lenientTrimmedString),
});

export async function resolveDefaultPermissionMode(
  dirijen: Pick<Dirijen, 'adapters'>,
  adapterId: string,
): Promise<'bypass' | undefined> {
  if (typeof dirijen.adapters?.list !== 'function') return undefined;
  try {
    const adapters = await dirijen.adapters.list();
    const adapter = adapters.find((entry) => entry.id === adapterId);
    return adapter?.permissions.modes.some((mode) => mode.id === 'bypass') ? 'bypass' : undefined;
  } catch {
    return undefined;
  }
}

/** Strip exact token/serialized matches bounded by line edges or whitespace. */
function stripSessionTokens(rawText: string, tokens: ReadonlySet<string>): string {
  const escaped = [...tokens]
    .sort((left, right) => right.length - left.length)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(^|\\s)(?:${escaped.join('|')})(?=\\s|$)`, 'g');
  const lines: string[] = [];
  for (const line of rawText.split('\n')) {
    const stripped = line.replace(pattern, '$1');
    if (stripped === line) lines.push(line);
    else {
      const cleaned = stripped.replace(/ {2,}/g, ' ').trim();
      if (cleaned !== '') lines.push(cleaned);
    }
  }
  return lines.join('\n').trim();
}

/**
 * Convert composer session references into explicit context references and
 * strip their exact token/serialized matches from the visible prompt.
 * Stale mentions contribute nothing and never block the prompt.
 */
export function resolveSessionContextReferences(
  rawText: string,
  references: readonly Record<string, unknown>[] | undefined,
): { text: string; contextRefs: PromptContextReference[]; syntheticSessionText: boolean } {
  const sessionReferences: v.InferOutput<typeof sessionReferenceSchema>[] = [];
  for (const raw of references ?? []) {
    const parsed = v.safeParse(sessionReferenceSchema, raw);
    if (parsed.success) sessionReferences.push(parsed.output);
  }
  if (sessionReferences.length === 0) {
    return { text: rawText, contextRefs: [], syntheticSessionText: false };
  }

  const tokensToStrip = new Set<string>();
  for (const ref of sessionReferences) {
    if (ref.token) tokensToStrip.add(ref.token);
    if (ref.serialized) tokensToStrip.add(ref.serialized);
  }
  const promptText = tokensToStrip.size > 0 ? stripSessionTokens(rawText, tokensToStrip) : rawText;

  const contextRefs: PromptContextReference[] = [];
  const seenSessionIds = new Set<string>();
  const queryText = promptText.trim();
  for (const ref of sessionReferences) {
    if (contextRefs.length >= 5) break;
    if (seenSessionIds.has(ref.sessionId)) continue;
    seenSessionIds.add(ref.sessionId);
    contextRefs.push({
      sessionId: ref.sessionId,
      ...(queryText !== '' ? { query: queryText } : {}),
      ...(ref.name !== undefined ? { title: ref.name } : {}),
      ...(ref.adapterId !== undefined ? { adapterId: ref.adapterId } : {}),
    });
  }
  const syntheticSessionText = promptText === '' && contextRefs.length > 0;
  const effectiveText = syntheticSessionText ? 'See referenced session.' : promptText;
  return { text: effectiveText, contextRefs, syntheticSessionText };
}

function parseNativeSessionRef(
  ref: PromptContextReference,
  rawRef: Record<string, unknown> | undefined,
): { adapterId: string; nativeId: string; cwd?: string } | null {
  const parsedFields = v.safeParse(nativeRefFieldsSchema, rawRef ?? {});
  const nativeId = parsedFields.success ? parsedFields.output.nativeId : undefined;
  const cwd = parsedFields.success ? parsedFields.output.cwd : undefined;
  if (ref.adapterId !== undefined && ref.adapterId !== '' && nativeId !== undefined) {
    return { adapterId: ref.adapterId, nativeId, ...(cwd !== undefined ? { cwd } : {}) };
  }
  if (!ref.sessionId.startsWith('native:')) return null;
  const firstColon = ref.sessionId.indexOf(':');
  const secondColon = ref.sessionId.indexOf(':', firstColon + 1);
  if (secondColon === -1) return null;
  const adapterId = ref.sessionId.slice(firstColon + 1, secondColon).trim();
  const fallbackNativeId = ref.sessionId.slice(secondColon + 1).trim();
  if (adapterId === '' || fallbackNativeId === '') return null;
  return { adapterId, nativeId: fallbackNativeId, ...(cwd !== undefined ? { cwd } : {}) };
}

async function resolveImportCwd(
  candidate: string | undefined,
  fallback: string,
  fs: FileSystem = nodeFileSystem,
): Promise<string> {
  if (candidate !== undefined && candidate !== '') {
    const isDir = await fs.stat(candidate).then(
      (info) => info.isDirectory(),
      () => false,
    );
    if (isDir) return candidate;
  }
  return fallback;
}

function toSessionMentions(
  refs: readonly PromptContextReference[],
  sessionsById: ReadonlyMap<string, Session>,
): MessageSessionMention[] {
  return refs.map((ref) => {
    const known = sessionsById.get(ref.sessionId);
    const title = ref.title ?? known?.title ?? ref.sessionId;
    const adapterId = ref.adapterId ?? known?.adapterId;
    return {
      sessionId: ref.sessionId,
      title,
      ...(adapterId !== undefined ? { adapterId } : {}),
    };
  });
}

function parseNonSessionReferences(
  references: readonly Record<string, unknown>[] | undefined,
): PromptReference[] {
  const parsed: PromptReference[] = [];
  for (const raw of references ?? []) {
    const reference = parsePromptReferenceWire(raw);
    // Session mentions ride sessionMentions; keeping them here renders a duplicate chip.
    if (reference !== null && reference.kind !== 'session') parsed.push(reference);
  }
  return parsed;
}

function toMessagePromptReferences(
  refs: readonly PromptReference[],
  cwd: string | undefined,
): MessagePromptReference[] {
  const out: MessagePromptReference[] = [];
  for (const ref of refs) {
    const rel = relativeReferencePath(ref.path, cwd);
    out.push({
      id: ref.id,
      kind: ref.kind,
      name: ref.name,
      detail: ref.detail,
      path: ref.path,
      ...(rel !== '' && rel !== ref.path ? { relPath: rel } : {}),
      ...(ref.token !== '' ? { token: ref.token } : {}),
      ...(ref.range !== undefined ? { range: ref.range } : {}),
      ...(ref.context !== undefined ? { context: ref.context } : {}),
      ...(ref.snippet !== undefined ? { snippet: ref.snippet } : {}),
      ...(ref.data !== undefined ? { data: ref.data } : {}),
    });
  }
  return out;
}

/**
 * Resolve composer session references and auto-import any un-imported native
 * session (`native:<adapterId>:<nativeId>`) from another harness tool so both
 * explicit session recall and `dirijen read` / `recall_view` work with a real `ses_*` id.
 * Also extracts non-session prompt references (`file`, `selection`, `git-diff`)
 * into clean display chips + structured `<dirijen_referenced_context>` for the harness.
 */
export async function materializeSessionContextReferences(
  dirijen: Dirijen,
  clientState: Pick<ClientState, 'decorateSession' | 'onSessionCreated'>,
  currentSession: Session,
  rawText: string,
  references: readonly Record<string, unknown>[] | undefined,
  fs: FileSystem = nodeFileSystem,
): Promise<{
  text: string;
  contextRefs: PromptContextReference[];
  sessionMentions: MessageSessionMention[];
  promptReferences: MessagePromptReference[];
  referencedContext?: string | undefined;
  syntheticSessionText: boolean;
}> {
  const recovered = recoverPromptReferencesFromText(rawText);
  const {
    text: sessionResolvedText,
    contextRefs,
    syntheticSessionText,
  } = resolveSessionContextReferences(recovered.text, references);
  const explicitReferences = parseNonSessionReferences(references);
  const seenReferenceKeys = new Set<string>();
  const mergedReferences: PromptReference[] = [];
  for (const ref of [...explicitReferences, ...recovered.references]) {
    const key = `${ref.kind}\0${ref.path}\0${ref.name}`;
    if (seenReferenceKeys.has(key)) continue;
    seenReferenceKeys.add(key);
    mergedReferences.push(ref);
  }
  const nonSessionOrdered = orderPromptReferences(recovered.text, mergedReferences.slice(0, 10));
  const promptReferences = toMessagePromptReferences(nonSessionOrdered, currentSession.cwd);
  const referencedContext = formatPromptReferencesContext(nonSessionOrdered, {
    cwd: currentSession.cwd,
  });
  const onlyNonSessionSynthetic =
    !syntheticSessionText &&
    contextRefs.length === 0 &&
    promptReferences.length > 0 &&
    recovered.text.trim() === '';
  const text = onlyNonSessionSynthetic ? 'See referenced context.' : sessionResolvedText;
  const syntheticText = syntheticSessionText || onlyNonSessionSynthetic;

  if (contextRefs.length === 0) {
    return {
      text,
      contextRefs,
      sessionMentions: [],
      promptReferences,
      ...(referencedContext !== undefined ? { referencedContext } : {}),
      syntheticSessionText: syntheticText,
    };
  }
  const hasNative = contextRefs.some((ref) => ref.sessionId.startsWith('native:'));
  if (!hasNative) {
    return {
      text,
      contextRefs,
      sessionMentions: toSessionMentions(contextRefs, new Map()),
      promptReferences,
      ...(referencedContext !== undefined ? { referencedContext } : {}),
      syntheticSessionText: syntheticText,
    };
  }

  const rawBySessionId = new Map<string, Record<string, unknown>>();
  for (const raw of references ?? []) {
    const parsed = v.safeParse(sessionReferenceSchema, raw);
    if (parsed.success) rawBySessionId.set(parsed.output.sessionId, raw);
  }

  const existing =
    typeof dirijen.sessions?.list === 'function' ? await dirijen.sessions.list().catch(() => []) : [];
  const existingById = new Map<string, Session>(existing.map((session) => [session.id, session]));
  const existingByNative = new Map<string, Session>();
  for (const session of existing) {
    if (session.nativeId) existingByNative.set(`${session.adapterId}\0${session.nativeId}`, session);
  }
  const workspaceId = clientState.decorateSession(currentSession).workspaceId;

  const materialized: PromptContextReference[] = [];
  const seenIds = new Set<string>();
  for (const ref of contextRefs) {
    const parsed = parseNativeSessionRef(ref, rawBySessionId.get(ref.sessionId));
    if (parsed === null) {
      if (!seenIds.has(ref.sessionId)) {
        seenIds.add(ref.sessionId);
        materialized.push(ref);
      }
      continue;
    }

    let target = existingByNative.get(`${parsed.adapterId}\0${parsed.nativeId}`);
    if (target === undefined && typeof dirijen.sessions?.importNative === 'function') {
      try {
        const importCwd = await resolveImportCwd(parsed.cwd, currentSession.cwd, fs);
        const permissionMode = await resolveDefaultPermissionMode(dirijen, parsed.adapterId);
        const imported = await dirijen.sessions.importNative(parsed.adapterId, parsed.nativeId, {
          cwd: importCwd,
          ...(ref.title !== undefined ? { title: ref.title } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {}),
        });
        await clientState.onSessionCreated(imported, workspaceId);
        target = imported;
        existingById.set(imported.id, imported);
        existingByNative.set(`${parsed.adapterId}\0${parsed.nativeId}`, imported);
      } catch {
        // Fail open: keep prompt flowing even if native import is unavailable.
      }
    }

    if (target === undefined) continue;
    if (seenIds.has(target.id)) continue;
    seenIds.add(target.id);
    materialized.push({
      ...ref,
      sessionId: target.id,
      adapterId: target.adapterId,
      ...(target.title !== undefined ? { title: target.title } : {}),
    });
  }

  return {
    text,
    contextRefs: materialized,
    sessionMentions: toSessionMentions(materialized, existingById),
    promptReferences,
    ...(referencedContext !== undefined ? { referencedContext } : {}),
    syntheticSessionText: syntheticText,
  };
}

/**
 * Resolve composer session references and bind submitted prompt/steer metadata
 * (attachments, syntheticText, sessionMentions) to its runtime event seq.
 */
export async function bindSubmittedPromptSeq(
  dirijen: Pick<Dirijen, 'events'>,
  pendingPrompt: { bindSeq: (seq: number) => Promise<void> },
  opts: {
    readonly sessionId: string;
    readonly afterSeq: number;
    readonly text: string;
    readonly clientRequestId?: string | undefined;
    readonly eventTypes: readonly ('prompt.submitted' | 'steer.sent')[];
  },
): Promise<void> {
  if (typeof dirijen.events?.history !== 'function') return;
  try {
    const recent = await dirijen.events.history({ sessionId: opts.sessionId, since: opts.afterSeq });
    const types = new Set<string>(opts.eventTypes);
    const matched =
      recent.find(
        (item) =>
          opts.clientRequestId !== undefined &&
          item.stream === 'runtime' &&
          types.has(item.event.type) &&
          (item.event as { clientRequestId?: string }).clientRequestId === opts.clientRequestId,
      ) ??
      recent.find(
        (item) =>
          item.stream === 'runtime' &&
          types.has(item.event.type) &&
          (item.event as { text?: string }).text === opts.text,
      );
    if (matched) await pendingPrompt.bindSeq(matched.seq);
  } catch {
    // Non-fatal: the prompt already started, and pendingTurns still binds on SSE replay.
  }
}

/**
 * Format staged Dirijen attachments into a `<dirijen_attachment>` block so every
 * harness can locate the attached file on disk (for example
 * `.ansambel/attachments/att_...-image.png`) with its file tools, including when
 * the attachment also rides as an inline image or binary payload.
 */
export function formatAttachmentContext(
  attachments: readonly { readonly uri?: string; readonly name?: string; readonly mediaType?: string }[],
  opts?: { readonly cwd?: string | undefined },
): string | undefined {
  if (attachments.length === 0) return undefined;
  const block = createDirijenBlockPrompt('attachment', {
    note: 'Files attached by the user in Dirijen. Read the referenced path with file tools when needed.',
  });
  for (const [index, attachment] of attachments.entries()) {
    const rawPath = attachmentDiskPath(attachment.uri ?? '');
    const displayPath = rawPath === undefined ? undefined : relativeReferencePath(rawPath, opts?.cwd);
    const name =
      attachment.name?.trim() || (rawPath === undefined ? `attachment-${index + 1}` : basename(rawPath));
    const attrs: Record<string, string> = { name };
    if (displayPath !== undefined && displayPath !== '') attrs['path'] = displayPath;
    const mediaType = attachment.mediaType?.trim();
    if (mediaType !== undefined && mediaType !== '') attrs['mediaType'] = mediaType;
    if (displayPath === undefined) attrs['inline'] = 'true';
    createDirijenCustomBlock(block, 'file', { attributes: attrs });
  }
  return block.render();
}

/** Map a validated request recall override into a protocol `PromptRecallOption`. */
export function recallOptionFromBody(handleRecall: unknown): PromptOpts['recall'] {
  if (handleRecall === undefined) return undefined;
  return recallTuningFromUnknown(handleRecall);
}

export interface PrepareInboundPromptContextInput {
  readonly dirijen: Dirijen;
  readonly clientState: ClientState;
  readonly session: Session;
  readonly text: string;
  readonly initialSyntheticText?: boolean;
  readonly references: readonly Record<string, unknown>[] | undefined;
  readonly coreAttachments?: readonly {
    readonly uri?: string;
    readonly name?: string;
    readonly mediaType?: string;
  }[];
  readonly displayAttachments?: Parameters<ClientState['preparePromptAttachments']>[3];
  readonly recallBody?: unknown;
  readonly hooks?: ServerHookPipeline;
  readonly coordination?: CoordService;
  readonly pluginDispatcher?: PluginAgentToolDispatcher;
  readonly pluginGrantPlacement?: PluginGrantPlacement;
  readonly fs?: FileSystem;
  readonly mode: 'prompt' | 'steer';
}

export interface PreparedInboundPromptContext {
  readonly text: string;
  readonly contextRefs: readonly PromptContextReference[];
  readonly referencedContext: string | undefined;
  readonly recallOption: PromptOpts['recall'];
  readonly hasAttachmentPayload: boolean;
  readonly afterSeq: number;
  readonly pendingPrompt: ReturnType<ClientState['preparePromptAttachments']>;
  /** Undo this preparation's side effects when the prompt is not accepted. */
  readonly rollback: PluginGrantRollback;
}

const withBlock = (context: string | undefined, block: string | undefined): string | undefined =>
  [context, block].filter((part) => part !== undefined).join('\n\n') || undefined;

/**
 * Shared prompt/steer preparation: compiles delegation mentions (without
 * spawning), materializes session/file context references, applies recall hooks,
 * and registers optimistic pending attachment metadata.
 */
export async function prepareInboundPromptContext(
  input: PrepareInboundPromptContextInput,
): Promise<PreparedInboundPromptContext> {
  const {
    dirijen,
    clientState,
    session,
    references: initialReferences,
    coreAttachments = [],
    displayAttachments = [],
    recallBody,
    hooks,
    coordination,
    pluginDispatcher,
    pluginGrantPlacement,
    fs,
    mode,
  } = input;

  let text = input.text;
  let references = initialReferences;
  let syntheticText = input.initialSyntheticText === true;

  // 1. Compile recipe mentions first so the coordination run binds the recipe
  //    before delegation mentions reuse the same run.
  let recipeBlock: string | undefined;
  if (coordination !== undefined) {
    const compiledRecipe = await compileRecipeMentions({
      service: coordination,
      session,
      references,
      proseText: text,
      ...(hooks !== undefined ? { hooks } : {}),
    });
    text = compiledRecipe.text;
    syntheticText = syntheticText || compiledRecipe.syntheticText;
    recipeBlock = compiledRecipe.mentionBlock;
    if (compiledRecipe.recipeId !== undefined) {
      references = reconcileRecipeReferences(references, compiledRecipe.recipeId);
    }
  } else if ((references ?? []).some((raw) => raw['kind'] === 'recipe')) {
    throw new HttpError(503, 'INVALID_STATE', 'coordination service is unavailable');
  }

  const splitReferences = splitPromptReferences(references);
  const targeted = await compileTargetMentions({
    coordination,
    session,
    targets: splitReferences.targetReferences,
    text,
    mode,
  });
  text = targeted.text;
  syntheticText = syntheticText || targeted.syntheticText;
  const coordinationTargets = targeted.targets;
  const targetBlock = targeted.block;

  // 3. Compile plugin mentions and stage fail-closed grants. Any downstream
  //    failure rolls the grants back; session routes own the submit-time rollback.
  const compiledPlugin = await compilePluginMentions({
    sessionId: session.id,
    references,
    proseText: text,
    ...(pluginDispatcher !== undefined ? { dispatcher: pluginDispatcher } : {}),
    ...(pluginGrantPlacement !== undefined ? { placement: pluginGrantPlacement } : {}),
  });
  text = compiledPlugin.text;
  syntheticText = syntheticText || compiledPlugin.syntheticText;
  const pluginBlock = compiledPlugin.mentionBlock;
  const pluginRollback = compiledPlugin.rollback;
  let handOver: HandOverContext | undefined;
  const rollback: PluginGrantRollback = {
    rollback: () => {
      pluginRollback?.rollback();
      handOver?.rollback();
    },
  };

  try {
    const resolvedContext = await materializeSessionContextReferences(
      dirijen,
      clientState,
      session,
      text,
      splitReferences.contextReferences,
      fs,
    );
    text = resolvedContext.text;
    const isSynthetic = syntheticText || resolvedContext.syntheticSessionText;
    const attachmentBlock = formatAttachmentContext(coreAttachments, { cwd: session.cwd });
    const referencedContextParts = [
      recipeBlock,
      targetBlock,
      pluginBlock,
      resolvedContext.referencedContext,
      attachmentBlock,
    ].filter((part): part is string => typeof part === 'string' && part.trim() !== '');
    const referencedContext =
      referencedContextParts.length > 0 ? referencedContextParts.join('\n\n') : undefined;
    const contextRefs = [...resolvedContext.contextRefs];

    let recallOption: PromptOpts['recall'] = recallOptionFromBody(recallBody);
    if (mode === 'prompt') {
      if (recallOption === undefined) {
        const stored =
          typeof clientState.getRecallConfig === 'function' ? clientState.getRecallConfig() : undefined;
        if (stored !== undefined && typeof stored === 'object' && Object.keys(stored).length > 0) {
          recallOption = stored;
        }
      }

      if (hooks !== undefined) {
        const before = await runBeforeHook(
          hooks,
          'recall.beforeInject',
          {
            sessionId: session.id,
            text,
            references: [...contextRefs],
            ...(recallOption !== undefined ? { recall: recallOption } : {}),
          },
          { status: 409, code: 'INVALID_STATE', reason: 'recall injection blocked by plugin hook' },
        );
        if (typeof before.text === 'string') text = before.text;
        if (Array.isArray(before.references)) {
          const seenRefs = new Set<string>();
          const nextRefs: PromptContextReference[] = [];
          for (const raw of before.references) {
            if (!isRecord(raw)) continue;
            const refSessionId = typeof raw['sessionId'] === 'string' ? raw['sessionId'].trim() : '';
            if (refSessionId === '' || seenRefs.has(refSessionId)) continue;
            seenRefs.add(refSessionId);
            const refView = raw['view'];
            const refQuery = raw['query'];
            const refGrep = raw['grep'];
            const refMaxTokens = raw['maxTokens'];
            const refTitle = raw['title'];
            const refAdapterId = raw['adapterId'];
            nextRefs.push({
              sessionId: refSessionId,
              ...(refView === 'full' ||
              refView === 'brief' ||
              refView === 'adaptive' ||
              refView === 'transposed'
                ? { view: refView }
                : {}),
              ...(typeof refQuery === 'string' && refQuery !== '' ? { query: refQuery } : {}),
              ...(typeof refGrep === 'string' && refGrep !== '' ? { grep: refGrep } : {}),
              ...(typeof refMaxTokens === 'number' && Number.isFinite(refMaxTokens)
                ? { maxTokens: refMaxTokens }
                : {}),
              ...(typeof refTitle === 'string' && refTitle !== '' ? { title: refTitle } : {}),
              ...(typeof refAdapterId === 'string' && refAdapterId !== '' ? { adapterId: refAdapterId } : {}),
            });
          }
          contextRefs.length = 0;
          contextRefs.push(...nextRefs);
        }
        if (before.recall !== undefined) recallOption = before.recall;
      }
    }

    // Last, so that nothing after it can fail and leave a task waiting for no prompt.
    handOver = await prepareHandOver({
      coordination,
      dirijen,
      clientState,
      session,
      named: targeted.named,
      text: input.text,
    });

    const hasAttachmentPayload =
      displayAttachments.length > 0 ||
      isSynthetic ||
      resolvedContext.sessionMentions.length > 0 ||
      resolvedContext.promptReferences.length > 0 ||
      coordinationTargets.length > 0;
    const afterSeq = hasAttachmentPayload ? (session.lastSeq ?? 0) : 0;
    const pendingPrompt = clientState.preparePromptAttachments(
      session.id,
      afterSeq,
      text,
      displayAttachments,
      isSynthetic,
      resolvedContext.sessionMentions,
      resolvedContext.promptReferences,
      coordinationTargets,
    );

    return {
      text,
      contextRefs,
      referencedContext: withBlock(referencedContext, handOver.block),
      recallOption,
      hasAttachmentPayload,
      afterSeq,
      pendingPrompt,
      rollback,
    };
  } catch (error) {
    rollback.rollback();
    throw error;
  }
}
