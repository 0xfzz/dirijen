/**
 * What dropping a chat on the composer can do. Both built-ins, and anything a
 * plugin adds, are contributions to one extension point, so the drop zones only
 * list what is registered.
 */
import type { PromptReference } from '@dirijen/web-sdk';
import {
  type SessionDropActionSpec,
  type SessionDropSource,
  sessionDropActionExtensionPoint,
} from '@dirijen/web-sdk/client';
import { buildSessionPromptReferenceFromSession, sessionReferenceOf } from '../composer/completion-logic.ts';
import { buildSessionAttachReference } from '../composer/mention-sources.ts';

const sessionOf = (source: SessionDropSource) => ({
  id: source.sessionId,
  adapterId: source.adapterId,
  ...(source.cwd !== undefined ? { cwd: source.cwd } : {}),
});

const recallReference = (source: SessionDropSource): PromptReference | null => {
  const reference = buildSessionPromptReferenceFromSession(sessionOf(source), source.title);
  if (reference === null || source.cwd === undefined) return reference;
  // Kept so switching this chip to Delegate still knows the other chat's folder.
  return { ...reference, data: { ...reference.data, cwd: source.cwd } };
};

const delegateReference = (source: SessionDropSource): PromptReference | null =>
  buildSessionAttachReference({ ...sessionOf(source), title: source.title });

export function delegateRefusal(source: SessionDropSource): string | null {
  if (source.current) return 'This is the current chat';
  if (source.archived) return 'This chat is archived';
  if (source.sessionId.startsWith('native:')) return 'Open it in Dirijen first';
  return null;
}

export const BUILTIN_SESSION_DROP_ACTIONS: readonly SessionDropActionSpec[] = [
  {
    id: 'delegate',
    order: 10,
    label: (source) => (source.title === '' ? 'Delegate to it' : `Delegate to “${source.title}”`),
    hint: 'This agent hands it the task',
    refusal: delegateRefusal,
    toReference: delegateReference,
  },
  {
    id: 'recall',
    order: 20,
    label: () => 'Recall from it',
    hint: 'Read it here; not run',
    toReference: recallReference,
  },
];

for (const spec of BUILTIN_SESSION_DROP_ACTIONS) {
  sessionDropActionExtensionPoint.contribute({
    id: spec.id,
    pluginId: 'dirijen',
    layer: 'builtin',
    priority: 0,
    order: spec.order ?? 100,
    spec,
  });
}

export type SessionChoice = 'delegate' | 'recall';

/** Which of the two built-in choices a reference stands for, if either. */
export function sessionChoiceOf(reference: PromptReference): SessionChoice | null {
  if (reference.kind === 'agent-session' && reference.sessionId !== undefined) return 'delegate';
  return sessionReferenceOf(reference) === null ? null : 'recall';
}

/** The same chat as the other choice, to replace `reference` in the prompt. */
export function switchSessionChoice(
  reference: PromptReference,
  choice: SessionChoice,
): PromptReference | null {
  const delegated = reference.kind === 'agent-session';
  const sessionId = delegated ? reference.sessionId : sessionReferenceOf(reference)?.sessionId;
  if (sessionId === undefined) return null;
  const cwd = reference.data?.['cwd'];
  const source: SessionDropSource = {
    sessionId,
    ...(typeof cwd === 'string' ? { cwd } : {}),
    adapterId: (delegated ? reference.adapterId : sessionReferenceOf(reference)?.adapterId) ?? '',
    title: reference.name,
    current: false,
    archived: false,
  };
  return choice === 'delegate' ? delegateReference(source) : recallReference(source);
}
