/**
 * Data-driven canonical tool presenter registry.
 *
 * New events carry `block.activity`; the presentation (operation icon/action
 * label/subject formatting + operation-specific body) is selected purely from
 * that canonical vocabulary. Legacy vendor heuristics live behind
 * `legacy-tool-presenter.tsx` and are only used when `activity` is absent.
 */

import {
  finalizeToolBlockActivity,
  formatMcpToolName,
  isMeaningfulToolValue,
  type ToolActivity,
  type ToolContent,
  type ToolFact,
  type ToolFileChange,
  type ToolMediaRef,
  type ToolOperation,
  type ToolSubject,
} from '@dirijen/web-sdk';
import { shortPath } from '@dirijen/web-sdk/ui/format';
import {
  ArrowsLeftRight,
  FilePlus,
  FileText,
  Globe,
  Image as ImageIcon,
  ListBullets,
  ListChecks,
  MagnifyingGlass,
  PencilSimple,
  PlugsConnected,
  Question,
  Terminal,
  Trash,
  UsersThree,
  Wrench,
} from '@phosphor-icons/react';
import type { ComponentType } from 'react';
import { assertNever, lookupDescriptor } from './descriptor-utils.ts';
import { workspaceImageUrl } from './tool-bodies/media-gallery.tsx';
import {
  AgentBody,
  FetchBody,
  FileChangeStructuredBody,
  GenericBody,
  MediaBody,
  ReadBody,
  SearchBody,
  ShellStructuredBody,
  type StructuredBodyProps,
  ToolContentList,
} from './tool-bodies/structured-bodies.tsx';
import type { ToolBodyId, ToolCallBlock, ToolIconId } from './tool-descriptors.ts';
import {
  parseExitFact,
  resolveToolOperationDescriptor,
  TOOL_OPERATION_DESCRIPTORS,
  type ToolOperationDescriptor,
  toolOperationDescriptor,
} from './tool-descriptors.ts';
import { toolInputFileChanges, withCanonicalHints } from './tool-input-changes.ts';

export type { ToolCallBlock } from './tool-descriptors.ts';

export type ToolIcon = ComponentType<{
  size?: number;
  className?: string;
  'aria-hidden'?: boolean;
}>;

export interface ToolOperationPresenter extends Omit<ToolOperationDescriptor, 'icon' | 'body'> {
  readonly icon: ToolIcon;
  readonly body: ComponentType<StructuredBodyProps>;
}

const TOOL_ICONS: Readonly<Record<ToolIconId, ToolIcon>> = {
  'file-text': FileText,
  'file-plus': FilePlus,
  pencil: PencilSimple,
  trash: Trash,
  'arrows-left-right': ArrowsLeftRight,
  'list-bullets': ListBullets,
  'magnifying-glass': MagnifyingGlass,
  terminal: Terminal,
  globe: Globe,
  'list-checks': ListChecks,
  question: Question,
  'users-three': UsersThree,
  image: ImageIcon,
  plugs: PlugsConnected,
  wrench: Wrench,
};

const TOOL_BODIES: Readonly<Record<ToolBodyId, ComponentType<StructuredBodyProps>>> = {
  read: ReadBody,
  'file-change': FileChangeStructuredBody,
  search: SearchBody,
  shell: ShellStructuredBody,
  fetch: FetchBody,
  agent: AgentBody,
  media: MediaBody,
  generic: GenericBody,
};

function presenterFor(descriptor: ToolOperationDescriptor): ToolOperationPresenter {
  return {
    ...descriptor,
    icon: lookupDescriptor(TOOL_ICONS, descriptor.icon, 'tool icon'),
    body: lookupDescriptor(TOOL_BODIES, descriptor.body, 'tool body'),
  };
}

export function resolveToolOperationPresenter(operation: string): ToolOperationPresenter {
  return presenterFor(resolveToolOperationDescriptor(operation));
}

/** Compatibility table of resolved operation presenters, derived from descriptors. */
export const TOOL_OPERATION_PRESENTERS: Readonly<Record<ToolOperation, ToolOperationPresenter>> =
  Object.fromEntries(
    Object.keys(TOOL_OPERATION_DESCRIPTORS).map((operation) => [
      operation,
      presenterFor(toolOperationDescriptor(operation as ToolOperation)),
    ]),
  ) as Readonly<Record<ToolOperation, ToolOperationPresenter>>;

function clip(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function formatToolSubject(subject: ToolSubject | undefined): string | undefined {
  if (subject === undefined || subject.type === 'none') return undefined;
  switch (subject.type) {
    case 'file': {
      const base = shortPath(subject.path, 3);
      if (subject.line === undefined) return base;
      return subject.endLine !== undefined && subject.endLine !== subject.line
        ? `${base}:${subject.line}-${subject.endLine}`
        : `${base}:${subject.line}`;
    }
    case 'files': {
      const first = subject.paths[0];
      if (first === undefined) return undefined;
      const extra = subject.paths.length - 1;
      return extra > 0
        ? `${shortPath(first, 3)} (+${extra} ${extra === 1 ? 'file' : 'files'})`
        : shortPath(first, 3);
    }
    case 'command':
      return clip(subject.command);
    case 'search':
      return subject.glob !== undefined ? `${subject.query} (${subject.glob})` : subject.query;
    case 'url':
      return subject.url;
    case 'question':
      return clip(subject.question);
    case 'agent':
      return subject.title ?? subject.agentId;
    case 'text':
      return clip(subject.text);
    default:
      return assertNever(subject as never);
  }
}

function subjectPath(subject: ToolSubject | undefined): string | undefined {
  if (subject?.type === 'file') return subject.path;
  if (subject?.type === 'files') return subject.paths[0];
  return undefined;
}

function collectMedia(content: readonly ToolContent[] | undefined): ToolMediaRef[] {
  if (content === undefined) return [];
  return content
    .filter((item): item is Extract<ToolContent, { type: 'media' }> => item.type === 'media')
    .map((item) => ({
      mediaId: item.mediaId,
      mediaType: item.mediaType,
      ...(item.name !== undefined ? { name: item.name } : {}),
      ...(item.width !== undefined ? { width: item.width } : {}),
      ...(item.height !== undefined ? { height: item.height } : {}),
      ...(item.bytes !== undefined ? { bytes: item.bytes } : {}),
    }));
}

function collectChanges(activity: ToolActivity, block: ToolCallBlock): ToolFileChange[] {
  const changes = [...(activity.changes ?? [])];
  for (const item of activity.content ?? []) {
    if (item.type !== 'diff') continue;
    if (!changes.some((change) => change.path === item.change.path && change.change === item.change.change)) {
      changes.push(item.change);
    }
  }
  // Harnesses that send only the raw tool input still show their edit as a diff card.
  return changes.length > 0 ? changes : toolInputFileChanges(block);
}

function mergeStreamText(output: string | undefined, texts: readonly string[]): string | undefined {
  const finalText = texts.filter((text) => text !== '').join('\n');
  const streamed = output ?? '';
  if (streamed === '') return finalText === '' ? undefined : finalText;
  if (finalText === '') return streamed;
  if (streamed === finalText || finalText.startsWith(streamed)) return finalText;
  if (streamed.startsWith(finalText)) return streamed;
  return `${streamed}\n${finalText}`;
}

export interface CanonicalToolModel {
  readonly kind: 'canonical';
  readonly operation: ToolOperation;
  readonly presenter: ToolOperationPresenter;
  readonly activity: ToolActivity;
  readonly action: string;
  readonly target?: string | undefined;
  readonly targetTitle?: string | undefined;
  readonly changes: ToolFileChange[];
  readonly facts: ToolFact[];
  readonly texts: string[];
  readonly media: ToolMediaRef[];
  readonly error?: string | undefined;
  readonly output?: string | undefined;
  readonly stats: { readonly added: number; readonly removed: number };
  readonly exitCode?: string | undefined;
  readonly imageCount: number;
  readonly hasChanges: boolean;
  readonly hasBody: boolean;
  readonly path?: string | undefined;
  readonly bodyProps: StructuredBodyProps;
}

function resolveToolAction(
  activity: ToolActivity,
  block: ToolCallBlock,
  operation: ToolOperation,
  presenter: ToolOperationPresenter,
): string {
  const rawIdentity = (activity.nativeName ?? block.name ?? '').trim();
  const genericLabel = presenter.label;
  const explicitLabel = activity.label?.trim();
  const formattedExplicit =
    explicitLabel !== undefined && explicitLabel !== ''
      ? (formatMcpToolName(explicitLabel) ?? explicitLabel)
      : undefined;
  if (formattedExplicit !== undefined && formattedExplicit !== genericLabel) return formattedExplicit;
  if (operation === 'mcp' || operation === 'other') {
    const derived = formatMcpToolName(rawIdentity) ?? rawIdentity;
    if (derived !== '') return derived;
  }
  return formattedExplicit ?? presenter.label;
}

function normalizeErrorText(text: string): string {
  return text.trim().replace(/\r\n/g, '\n');
}

/**
 * Suppress duplicate neutral output/content entries when a failed tool call
 * already surfaces the exact same text inside its destructive error block.
 */
export function dedupeToolError(
  error: string | undefined,
  texts: readonly string[],
  output: string | undefined,
  content: readonly ToolContent[],
): {
  readonly texts: string[];
  readonly output: string | undefined;
  readonly content: ToolContent[];
} {
  if (error === undefined || error.trim() === '') {
    return { texts: [...texts], output, content: [...content] };
  }
  const normalizedError = normalizeErrorText(error);
  const dedupedTexts = texts.filter((text) => normalizeErrorText(text) !== normalizedError);
  const dedupedContent = content.filter(
    (item) => item.type !== 'text' || normalizeErrorText(item.text) !== normalizedError,
  );
  const dedupedOutput =
    output !== undefined && normalizeErrorText(output) === normalizedError ? undefined : output;
  return { texts: dedupedTexts, output: dedupedOutput, content: dedupedContent };
}

export function resolveCanonicalToolModel(block: ToolCallBlock, sessionId?: string): CanonicalToolModel {
  const activity = finalizeToolBlockActivity(withCanonicalHints(block));
  const operation: ToolOperation = activity.operation;
  const presenter = resolveToolOperationPresenter(operation);
  const changes = collectChanges(activity, block);
  const facts = activity.facts ?? [];
  const rawTexts = (activity.content ?? [])
    .filter((item): item is Extract<ToolContent, { type: 'text' }> => item.type === 'text')
    .map((item) => item.text)
    .filter((text) => text !== '');
  const media = collectMedia(activity.content);
  const error = activity.error;
  const path = subjectPath(activity.subject) ?? changes[0]?.path;
  const rawOutput = mergeStreamText(block.output, rawTexts);
  const deduped = dedupeToolError(error, rawTexts, rawOutput, activity.content ?? []);
  const texts = deduped.texts;
  const output = deduped.output;
  const content = deduped.content;
  const added = changes.reduce((sum, change) => sum + (change.addedLines ?? 0), 0);
  const removed = changes.reduce((sum, change) => sum + (change.removedLines ?? 0), 0);
  const subjectText = formatToolSubject(activity.subject);
  const target =
    subjectText ??
    (changes.length > 0 && changes[0] !== undefined
      ? formatToolSubject({
          type: 'files',
          paths: changes.map((change) => change.path),
        })
      : undefined);
  const imageFallback =
    media.length === 0 &&
    path !== undefined &&
    sessionId !== undefined &&
    workspaceImageUrl(sessionId, path) !== undefined;
  const activityInput = activity.input ?? block.input;
  const hasInput = isMeaningfulToolValue(activityInput, { emptyArrayIsMeaningful: true });
  const hasDeclarative = content.some(
    (item) =>
      item.type === 'markdown' || item.type === 'code' || item.type === 'checklist' || item.type === 'table',
  );
  const rawAvailable =
    (operation === 'mcp' || operation === 'other') &&
    (hasInput || block.result !== undefined || (block.output ?? '') !== '');
  const hasChanges = changes.length > 0;
  const hasBody =
    hasChanges ||
    hasDeclarative ||
    hasInput ||
    texts.length > 0 ||
    media.length > 0 ||
    imageFallback ||
    facts.length > 0 ||
    (error !== undefined && error !== '') ||
    (block.output ?? '') !== '' ||
    rawAvailable;
  const bodyProps: StructuredBodyProps = {
    operation,
    subject: activity.subject,
    facts,
    texts,
    media,
    changes,
    content,
    path,
    sessionId,
    status: block.status,
    error,
    input: block.input,
    activityInput,
    result: block.result,
    output,
  };
  return {
    kind: 'canonical',
    operation,
    presenter,
    activity,
    action: resolveToolAction(activity, block, operation, presenter),
    target,
    targetTitle:
      activity.subject?.type === 'file'
        ? activity.subject.path
        : activity.subject?.type === 'command'
          ? activity.subject.command
          : activity.subject?.type === 'url'
            ? activity.subject.url
            : target,
    changes,
    facts,
    texts,
    media,
    error,
    output,
    stats: { added, removed },
    exitCode: parseExitFact(facts),
    imageCount: media.length + (imageFallback ? 1 : 0),
    hasChanges,
    hasBody,
    path,
    bodyProps,
  };
}

export function isFileChangeOperation(operation: ToolOperation): boolean {
  return resolveToolOperationDescriptor(operation).fileChange;
}

/** Composable mixed-content renderer keyed by canonical content type. */
export { ToolContentList };
