import {
  composePromptWithReferences,
  type PromptBody,
  type PromptReference,
  type Session,
  type UploadedAttachment,
} from '@dirijen/web-sdk';
import { type ComposerDraft, runComposerInterceptors, type SessionApi } from '@dirijen/web-sdk/client';
import { useToast } from '@dirijen/web-sdk/ui';
import { deriveTitleFromText } from '@dirijen/web-sdk/ui/format';
import { useCallback, useState } from 'react';
import { useSessionSync } from '../hooks/app-context.tsx';
import { rememberSessionTitle } from '../sidebar/session-title.ts';
import { type Refusal, refusalOf } from '../thread/controls/refusal.tsx';
import type { BusyBehaviour } from './composer-toolbar.tsx';
import type { DraftAttachment } from './use-attachment-drafts.ts';

export type ComposerSubmitClient = Pick<SessionApi, 'rename' | 'prompt' | 'interrupt'>;

/**
 * Everything the composer held at submit time, snapshotted BEFORE the draft
 * is cleared so a failed submission can restore the complete draft — not
 * just its text. `text` is the user-visible draft text (the raw composer
 * value, `@`-tokens intact), never the composed/transformed prompt the
 * server rewrites; attachment-only submits restore their attachments with
 * an empty text.
 */
export interface ComposerDraftSnapshot {
  readonly text: string;
  readonly references: readonly PromptReference[];
  readonly attachments: readonly (DraftAttachment & { readonly uploaded: UploadedAttachment })[];
  readonly submittedKeys: ReadonlySet<string>;
}

let clientRequestCounter = 0;

/**
 * One opaque correlation id per submission. Sent with the prompt and echoed
 * on `prompt.submitted`/`steer.sent`, so the fold reconciles the optimistic
 * bubble by id even when server transforms change the visible text.
 */
export function newClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `req_${crypto.randomUUID()}`;
  }
  clientRequestCounter += 1;
  return `req_${Date.now().toString(36)}_${clientRequestCounter.toString(36)}`;
}

/**
 * Handles prompt submission, interceptor execution, auto-title derivation,
 * and interrupting a running turn.
 */
export function useComposerSubmit({
  client,
  sessionId,
  session,
  text,
  references,
  readyAttachments,
  uploadingAny,
  hasAttachmentErrors,
  onResetMenus,
  onClearAfterSubmit,
  onClearReferences,
  onConsumeSubmittedDrafts,
  onOptimisticSubmit,
  onRestoreDraft,
  onRestoreText,
}: {
  client: ComposerSubmitClient;
  sessionId: string;
  session: Session | undefined;
  text: string;
  references: readonly PromptReference[];
  readyAttachments: readonly (DraftAttachment & { readonly uploaded: UploadedAttachment })[];
  uploadingAny: boolean;
  hasAttachmentErrors: boolean;
  onResetMenus: () => void;
  onClearAfterSubmit: (trimmedText: string) => void;
  onClearReferences: () => void;
  onConsumeSubmittedDrafts: (keys: ReadonlySet<string>) => void;
  /**
   * Remote-first optimistic submit: append the user bubble locally BEFORE
   * the prompt request (zero extra RTT on the critical path) and return a
   * discard callback for rollback on failure. Optional — hosts without a
   * mounted transcript folder fall back to clear-on-success.
   */
  onOptimisticSubmit?: (
    sessionId: string,
    text: string,
    attachments: Array<{ id: string; name: string; mediaType: string }>,
    clientRequestId: string,
  ) => (() => void) | null;
  /**
   * Restore the COMPLETE pre-submit draft (text + references + ready
   * attachments + their draft keys) when submission fails after the draft
   * was cleared. Preferred over `onRestoreText`.
   */
  onRestoreDraft?: (snapshot: ComposerDraftSnapshot) => void;
  /** Legacy fallback: restore only the submitted text when submission fails. */
  onRestoreText?: (text: string) => void;
}) {
  const toast = useToast();
  const { upsertSession } = useSessionSync();
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [sending, setSending] = useState<BusyBehaviour | 'send' | null>(null);
  const [stopping, setStopping] = useState(false);

  const clearRefusal = useCallback(() => setRefusal(null), []);

  const dispatchPrompt = useCallback(
    (
      composedText: string,
      titleSeedText: string,
      opts: {
        readonly onBusy?: BusyBehaviour | undefined;
        readonly references: readonly PromptReference[];
        readonly attachmentsPayload: Array<{
          id: string;
          name: string;
          mediaType: string;
        }>;
        readonly clearDraftAfterSuccess: boolean;
        readonly submittedKeys: ReadonlySet<string>;
        readonly draftSnapshot: ComposerDraftSnapshot;
      },
    ): void => {
      setSending(opts.onBusy ?? 'send');
      setRefusal(null);
      onResetMenus();

      if (
        session !== undefined &&
        (session.title === undefined || session.title.trim() === '') &&
        !composedText.startsWith('/')
      ) {
        const titleSeed =
          titleSeedText !== ''
            ? titleSeedText
            : opts.references.length > 0
              ? opts.references.map((item) => item.name).join(', ')
              : opts.attachmentsPayload.map((item) => item.name).join(', ');
        const derived = deriveTitleFromText(titleSeed, 72);
        if (derived !== null) {
          rememberSessionTitle(session.id, derived);
          void client
            .rename(session.id, { title: derived })
            .then(upsertSession)
            .catch(() => {});
        }
      }

      const initialDraft: ComposerDraft = {
        text: composedText,
        references: [...opts.references],
        attachments: [...opts.attachmentsPayload],
        onBusy: opts.onBusy,
      };

      // Optimistic path (remote-first): once interceptors pass, the user
      // bubble paints locally and the draft clears BEFORE the prompt RTT;
      // a submission failure discards the bubble and restores the complete
      // pre-submit draft snapshot (`opts.draftSnapshot`), not just its text.
      const clientRequestId = newClientRequestId();
      let discardOptimistic: (() => void) | null = null;
      let clearedDraft = false;
      void runComposerInterceptors(initialDraft, async (finalDraft) => {
        const nextText = typeof finalDraft.text === 'string' ? finalDraft.text : composedText;
        const nextAttachments = Array.isArray(finalDraft.attachments)
          ? (finalDraft.attachments as typeof opts.attachmentsPayload)
          : opts.attachmentsPayload;
        const nextReferences = Array.isArray(finalDraft.references)
          ? (finalDraft.references as readonly PromptReference[])
          : opts.references;
        // `references` rides alongside the composed text: the server resolves
        // session-kind references into a digest prepended as structured
        // context, so no digest text is injected into the visible prompt here.
        const body: PromptBody = {
          ...(nextText !== '' ? { text: nextText } : {}),
          clientRequestId,
          ...(opts.onBusy === undefined ? {} : { onBusy: opts.onBusy }),
          ...(nextAttachments.length > 0 ? { attachments: nextAttachments } : {}),
          ...(nextReferences.length > 0 ? { references: [...nextReferences] } : {}),
        };
        if (opts.clearDraftAfterSuccess) {
          discardOptimistic =
            onOptimisticSubmit?.(sessionId, nextText, nextAttachments, clientRequestId) ?? null;
          onClearAfterSubmit(titleSeedText);
          onClearReferences();
          onConsumeSubmittedDrafts(opts.submittedKeys);
          clearedDraft = true;
        }
        const accepted = await client.prompt(sessionId, body);
        if (accepted.queued === true) toast.push('Queued behind current turn.', 'info');
        else if (opts.onBusy === 'steer') toast.push('Sent into the running turn.', 'info');
      })
        .catch((error: unknown) => {
          discardOptimistic?.();
          if (clearedDraft) {
            if (onRestoreDraft !== undefined) onRestoreDraft(opts.draftSnapshot);
            else onRestoreText?.(opts.draftSnapshot.text);
          }
          setRefusal(refusalOf(error));
        })
        .finally(() => setSending(null));
    },
    [
      client,
      onClearAfterSubmit,
      onClearReferences,
      onConsumeSubmittedDrafts,
      onOptimisticSubmit,
      onRestoreDraft,
      onRestoreText,
      onResetMenus,
      session,
      sessionId,
      toast,
      upsertSession,
    ],
  );

  const send = useCallback(
    (onBusy?: BusyBehaviour): void => {
      const trimmed = text.trim();
      if (sending !== null || uploadingAny || hasAttachmentErrors) return;
      if (trimmed === '' && readyAttachments.length === 0 && references.length === 0) return;

      const composedText = references.length > 0 ? composePromptWithReferences(trimmed, references) : trimmed;
      const submittedKeys = new Set(readyAttachments.map((item) => item.key));
      const attachmentsPayload = readyAttachments.map((item) => ({
        id: item.uploaded.id,
        name: item.uploaded.name,
        mediaType: item.uploaded.mediaType,
      }));
      // Snapshot the user-visible draft BEFORE anything clears it: raw text
      // (tokens intact, not the composed prompt), references, ready
      // attachments and their draft keys — restored wholesale on failure.
      const draftSnapshot: ComposerDraftSnapshot = {
        text,
        references: [...references],
        attachments: [...readyAttachments],
        submittedKeys,
      };

      dispatchPrompt(composedText, trimmed, {
        onBusy,
        references,
        attachmentsPayload,
        clearDraftAfterSuccess: true,
        submittedKeys,
        draftSnapshot,
      });
    },
    [dispatchPrompt, hasAttachmentErrors, readyAttachments, references, sending, text, uploadingAny],
  );

  const sendDirect = useCallback(
    (directText: string, onBusy?: BusyBehaviour): void => {
      const trimmed = directText.trim();
      if (sending !== null || trimmed === '') return;
      dispatchPrompt(trimmed, trimmed, {
        onBusy,
        references: [],
        attachmentsPayload: [],
        clearDraftAfterSuccess: false,
        submittedKeys: new Set(),
        draftSnapshot: { text: directText, references: [], attachments: [], submittedKeys: new Set() },
      });
    },
    [dispatchPrompt, sending],
  );

  const stop = useCallback((): void => {
    if (stopping) return;
    setStopping(true);
    setRefusal(null);
    void client
      .interrupt(sessionId)
      .then(() => toast.push('Interrupt requested.', 'info'))
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setStopping(false));
  }, [client, sessionId, stopping, toast]);

  return {
    refusal,
    clearRefusal,
    sending,
    stopping,
    send,
    sendDirect,
    stop,
  };
}
