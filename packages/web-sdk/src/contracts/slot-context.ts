/**
 * Typed host slot-context contracts and Valibot decoders for plugin slots.
 *
 * `<Slot>` passes an opaque `unknown` context to plugin `when`/`render`
 * callbacks. Plugins should parse that payload through these shared helpers
 * instead of casting `raw as T`: malformed or renamed fields degrade to safe
 * defaults (`{}` / omitted keys) while reporting structured diagnostics.
 *
 * Host payload contracts mirrored here live in `packages/web/src/client`:
 *   - `composer.backdrop` / `composer.above|below|tray|actions|status`
 *   - `transcript.above|below`
 *   - `sidebar.session.overlay`
 */
import * as v from 'valibot';
import { isRecord } from '../shared/primitives.ts';

/** Stable slot ids used by bundled plugins and the host extension surface. */
export const SLOT_IDS = {
  composerBackdrop: 'composer.backdrop',
  composerTray: 'composer.tray',
  composerActionsRight: 'composer.actions.right',
  composerActionsLeft: 'composer.actions.left',
  composerStatus: 'composer.status',
  composerAbove: 'composer.above',
  composerBelow: 'composer.below',
  transcriptAbove: 'transcript.above',
  transcriptBelow: 'transcript.below',
  sidebarSessionOverlay: 'sidebar.session.overlay',
} as const;

export type KnownSlotId = (typeof SLOT_IDS)[keyof typeof SLOT_IDS];

export interface SlotContextIssue {
  readonly path: string;
  readonly message: string;
}

export interface SlotContextDecodeResult<T> {
  readonly ok: boolean;
  readonly value: T;
  readonly issues: readonly SlotContextIssue[];
}

export type SlotIssueReporter = (issue: SlotContextIssue) => void;

/** Minimal session shape carried by slot contexts (host passes a full Session). */
export interface SlotSessionContext {
  readonly id: string;
  readonly workspaceId?: string | undefined;
  readonly state?: string | undefined;
  readonly title?: string | undefined;
  readonly cwd?: string | undefined;
  readonly adapterId?: string | undefined;
}

/** Minimal workspace shape carried by sidebar slot contexts. */
export interface SlotWorkspaceContext {
  readonly id: string;
  readonly name?: string | undefined;
}

/** Context passed to `composer.backdrop` (aquarium) and composer sub-slots. */
export interface ComposerBackdropContext {
  readonly sessionId?: string | undefined;
  readonly session?: SlotSessionContext | null | undefined;
  readonly busy?: boolean | undefined;
}

/** Context passed to `composer.tray` (quick prompt) and composer action/status slots. */
export interface ComposerSlotContext extends ComposerBackdropContext {
  readonly workspaceId?: string | undefined;
  readonly surface?: string | undefined;
  readonly showStats?: boolean | undefined;
}

/** Context passed to `transcript.above|below` (pickaxe-hammer). */
export interface TranscriptSlotContext {
  readonly session?: SlotSessionContext | null | undefined;
  readonly busy?: boolean | undefined;
  readonly messages?: readonly unknown[] | undefined;
}

/** Context passed to `sidebar.session.overlay` (pickaxe-hammer sidebar row). */
export interface SidebarSessionOverlayContext {
  readonly session?: SlotSessionContext | null | undefined;
  readonly workspace?: SlotWorkspaceContext | null | undefined;
}

/** Generic fallback for plugin-defined or unknown slot ids. */
export type GenericSlotContext = Readonly<Record<string, unknown>>;

export interface SlotContextMap {
  readonly 'composer.backdrop': ComposerBackdropContext;
  readonly 'composer.tray': ComposerSlotContext;
  readonly 'composer.actions.right': ComposerSlotContext;
  readonly 'composer.actions.left': ComposerSlotContext;
  readonly 'composer.status': ComposerSlotContext;
  readonly 'composer.above': ComposerSlotContext;
  readonly 'composer.below': ComposerSlotContext;
  readonly 'transcript.above': TranscriptSlotContext;
  readonly 'transcript.below': TranscriptSlotContext;
  readonly 'sidebar.session.overlay': SidebarSessionOverlayContext;
}

export type SlotContextFor<TSlotId extends KnownSlotId> = SlotContextMap[TSlotId];

export type KnownSlotContextValue = SlotContextMap[KnownSlotId];
export type AnySlotContext = KnownSlotContextValue | GenericSlotContext;

const nonEmptyStringSchema = v.pipe(v.string(), v.minLength(1));

export const slotSessionContextSchema = v.object({
  id: nonEmptyStringSchema,
  workspaceId: v.optional(v.string()),
  state: v.optional(v.string()),
  title: v.optional(v.string()),
  cwd: v.optional(v.string()),
  adapterId: v.optional(v.string()),
});

export const slotWorkspaceContextSchema = v.object({
  id: nonEmptyStringSchema,
  name: v.optional(v.string()),
});

const nullableSessionSchema = v.optional(v.nullable(slotSessionContextSchema));
const nullableWorkspaceSchema = v.optional(v.nullable(slotWorkspaceContextSchema));

export const composerBackdropContextSchema = v.object({
  sessionId: v.optional(v.string()),
  session: nullableSessionSchema,
  busy: v.optional(v.boolean()),
});

export const composerSlotContextSchema = v.object({
  sessionId: v.optional(v.string()),
  session: nullableSessionSchema,
  busy: v.optional(v.boolean()),
  workspaceId: v.optional(v.string()),
  surface: v.optional(v.string()),
  showStats: v.optional(v.boolean()),
});

export const transcriptSlotContextSchema = v.object({
  session: nullableSessionSchema,
  busy: v.optional(v.boolean()),
  messages: v.optional(v.array(v.unknown())),
});

export const sidebarSessionOverlayContextSchema = v.object({
  session: nullableSessionSchema,
  workspace: nullableWorkspaceSchema,
});

export const genericSlotContextSchema = v.record(v.string(), v.unknown());

function rootIssues(raw: unknown): SlotContextIssue[] {
  if (isRecord(raw)) return [];
  const received = raw === null ? 'null' : Array.isArray(raw) ? 'array' : typeof raw;
  return [{ path: '', message: `expected a slot context object, received ${received}` }];
}

function issuePath(prefix: string, issue: v.BaseIssue<unknown>): string {
  const nested = issue.path?.map((item) => String(item.key)).join('.') ?? '';
  if (prefix === '') return nested;
  return nested === '' ? prefix : `${prefix}.${nested}`;
}

function readField<TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>>(
  schema: TSchema,
  raw: unknown,
  path: string,
  issues: SlotContextIssue[],
): v.InferOutput<TSchema> | undefined {
  const parsed = v.safeParse(schema, raw);
  if (parsed.success) return parsed.output;
  for (const issue of parsed.issues) {
    issues.push({ path: issuePath(path, issue), message: issue.message });
  }
  return undefined;
}

function reportIssues(issues: readonly SlotContextIssue[], onIssue?: SlotIssueReporter): void {
  if (onIssue === undefined) return;
  for (const issue of issues) onIssue(issue);
}

function sessionField(
  raw: Record<string, unknown>,
  issues: SlotContextIssue[],
): SlotSessionContext | null | undefined {
  return readField(nullableSessionSchema, raw['session'], 'session', issues);
}

function workspaceField(
  raw: Record<string, unknown>,
  issues: SlotContextIssue[],
): SlotWorkspaceContext | null | undefined {
  return readField(nullableWorkspaceSchema, raw['workspace'], 'workspace', issues);
}

function result<T>(issues: readonly SlotContextIssue[], value: T): SlotContextDecodeResult<T> {
  return { ok: issues.length === 0, value, issues };
}

export function decodeComposerBackdropContext(
  raw: unknown,
): SlotContextDecodeResult<ComposerBackdropContext> {
  const issues = rootIssues(raw);
  if (!isRecord(raw)) return result(issues, {});
  const sessionId = readField(v.optional(v.string()), raw['sessionId'], 'sessionId', issues);
  const session = sessionField(raw, issues);
  const busy = readField(v.optional(v.boolean()), raw['busy'], 'busy', issues);
  const value: ComposerBackdropContext = {
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(session !== undefined ? { session } : {}),
    ...(busy !== undefined ? { busy } : {}),
  };
  return result(issues, value);
}

export function parseComposerBackdropContext(
  raw: unknown,
  onIssue?: SlotIssueReporter,
): ComposerBackdropContext {
  const decoded = decodeComposerBackdropContext(raw);
  reportIssues(decoded.issues, onIssue);
  return decoded.value;
}

export function decodeComposerSlotContext(raw: unknown): SlotContextDecodeResult<ComposerSlotContext> {
  const issues = rootIssues(raw);
  if (!isRecord(raw)) return result(issues, {});
  const sessionId = readField(v.optional(v.string()), raw['sessionId'], 'sessionId', issues);
  const session = sessionField(raw, issues);
  const busy = readField(v.optional(v.boolean()), raw['busy'], 'busy', issues);
  const workspaceId = readField(v.optional(v.string()), raw['workspaceId'], 'workspaceId', issues);
  const surface = readField(v.optional(v.string()), raw['surface'], 'surface', issues);
  const showStats = readField(v.optional(v.boolean()), raw['showStats'], 'showStats', issues);
  const value: ComposerSlotContext = {
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(session !== undefined ? { session } : {}),
    ...(busy !== undefined ? { busy } : {}),
    ...(workspaceId !== undefined ? { workspaceId } : {}),
    ...(surface !== undefined ? { surface } : {}),
    ...(showStats !== undefined ? { showStats } : {}),
  };
  return result(issues, value);
}

export function parseComposerSlotContext(raw: unknown, onIssue?: SlotIssueReporter): ComposerSlotContext {
  const decoded = decodeComposerSlotContext(raw);
  reportIssues(decoded.issues, onIssue);
  return decoded.value;
}

export function decodeTranscriptSlotContext(raw: unknown): SlotContextDecodeResult<TranscriptSlotContext> {
  const issues = rootIssues(raw);
  if (!isRecord(raw)) return result(issues, {});
  const session = sessionField(raw, issues);
  const busy = readField(v.optional(v.boolean()), raw['busy'], 'busy', issues);
  const messages = readField(v.optional(v.array(v.unknown())), raw['messages'], 'messages', issues);
  const value: TranscriptSlotContext = {
    ...(session !== undefined ? { session } : {}),
    ...(busy !== undefined ? { busy } : {}),
    ...(messages !== undefined ? { messages } : {}),
  };
  return result(issues, value);
}

export function parseTranscriptSlotContext(raw: unknown, onIssue?: SlotIssueReporter): TranscriptSlotContext {
  const decoded = decodeTranscriptSlotContext(raw);
  reportIssues(decoded.issues, onIssue);
  return decoded.value;
}

export function decodeSidebarSessionOverlayContext(
  raw: unknown,
): SlotContextDecodeResult<SidebarSessionOverlayContext> {
  const issues = rootIssues(raw);
  if (!isRecord(raw)) return result(issues, {});
  const session = sessionField(raw, issues);
  const workspace = workspaceField(raw, issues);
  const value: SidebarSessionOverlayContext = {
    ...(session !== undefined ? { session } : {}),
    ...(workspace !== undefined ? { workspace } : {}),
  };
  return result(issues, value);
}

export function parseSidebarSessionOverlayContext(
  raw: unknown,
  onIssue?: SlotIssueReporter,
): SidebarSessionOverlayContext {
  const decoded = decodeSidebarSessionOverlayContext(raw);
  reportIssues(decoded.issues, onIssue);
  return decoded.value;
}

export function decodeGenericSlotContext(raw: unknown): SlotContextDecodeResult<GenericSlotContext> {
  const issues = rootIssues(raw);
  if (!isRecord(raw)) return result(issues, {});
  const parsed = v.safeParse(genericSlotContextSchema, raw);
  if (!parsed.success) {
    for (const issue of parsed.issues) {
      issues.push({ path: issuePath('', issue), message: issue.message });
    }
    return result(issues, {});
  }
  return result(issues, parsed.output);
}

export function parseGenericSlotContext(raw: unknown, onIssue?: SlotIssueReporter): GenericSlotContext {
  const decoded = decodeGenericSlotContext(raw);
  reportIssues(decoded.issues, onIssue);
  return decoded.value;
}

export function decodeSlotContext<TSlotId extends KnownSlotId>(
  slotId: TSlotId,
  raw: unknown,
): SlotContextDecodeResult<SlotContextMap[TSlotId]>;
export function decodeSlotContext(slotId: string, raw: unknown): SlotContextDecodeResult<AnySlotContext>;
export function decodeSlotContext(slotId: string, raw: unknown): SlotContextDecodeResult<AnySlotContext> {
  switch (slotId) {
    case SLOT_IDS.composerBackdrop:
      return decodeComposerBackdropContext(raw);
    case SLOT_IDS.composerTray:
    case SLOT_IDS.composerActionsRight:
    case SLOT_IDS.composerActionsLeft:
    case SLOT_IDS.composerStatus:
    case SLOT_IDS.composerAbove:
    case SLOT_IDS.composerBelow:
      return decodeComposerSlotContext(raw);
    case SLOT_IDS.transcriptAbove:
    case SLOT_IDS.transcriptBelow:
      return decodeTranscriptSlotContext(raw);
    case SLOT_IDS.sidebarSessionOverlay:
      return decodeSidebarSessionOverlayContext(raw);
    default:
      return decodeGenericSlotContext(raw);
  }
}

export function parseSlotContext<TSlotId extends KnownSlotId>(
  slotId: TSlotId,
  raw: unknown,
  onIssue?: SlotIssueReporter,
): SlotContextMap[TSlotId];
export function parseSlotContext(slotId: string, raw: unknown, onIssue?: SlotIssueReporter): AnySlotContext;
export function parseSlotContext(slotId: string, raw: unknown, onIssue?: SlotIssueReporter): AnySlotContext {
  const decoded = decodeSlotContext(slotId, raw);
  reportIssues(decoded.issues, onIssue);
  return decoded.value;
}

export function slotContextDecoderFor(
  slotId: string,
): (raw: unknown, onIssue?: SlotIssueReporter) => AnySlotContext {
  return (raw, onIssue) => parseSlotContext(slotId, raw, onIssue);
}
