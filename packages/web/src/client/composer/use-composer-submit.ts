import {
  composePromptWithReferences,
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

      void runComposerInterceptors(initialDraft, async (finalDraft) => {
        const nextText = typeof finalDraft.text === 'string' ? finalDraft.text : composedText;
        const nextAttachments = Array.isArray(finalDraft.attachments)
          ? (finalDraft.attachments as typeof opts.attachmentsPayload)
          : opts.attachmentsPayload;
        const accepted = await client.prompt(sessionId, {
          ...(nextText !== '' ? { text: nextText } : {}),
          ...(opts.onBusy === undefined ? {} : { onBusy: opts.onBusy }),
          ...(nextAttachments.length > 0 ? { attachments: nextAttachments } : {}),
        });
        if (opts.clearDraftAfterSuccess) {
          onClearAfterSubmit(titleSeedText);
          onClearReferences();
          onConsumeSubmittedDrafts(opts.submittedKeys);
        }
        if (accepted.queued === true) toast.push('Queued behind current turn.', 'info');
        else if (opts.onBusy === 'steer') toast.push('Sent into the running turn.', 'info');
      })
        .catch((error: unknown) => setRefusal(refusalOf(error)))
        .finally(() => setSending(null));
    },
    [
      client,
      onClearAfterSubmit,
      onClearReferences,
      onConsumeSubmittedDrafts,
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

      dispatchPrompt(composedText, trimmed, {
        onBusy,
        references,
        attachmentsPayload,
        clearDraftAfterSuccess: true,
        submittedKeys,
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
