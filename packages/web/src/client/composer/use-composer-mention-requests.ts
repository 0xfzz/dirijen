import type { PromptReference, Session } from '@dirijen/web-sdk';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { subscribeMentionRequests, takePendingMentionRequests } from '../lib/composer-mention.ts';
import {
  buildAgentProfileReference,
  buildSessionAttachReference,
  findMentionPaletteMatch,
} from './mention-sources.ts';
import type { PromptSurfaceHandle } from './prompt-editor.tsx';
import type { ComposerClient } from './use-composer-controller.tsx';
import type { usePromptDraftSync } from './use-prompt-draft-sync.ts';

interface ResettableMenu {
  reset: () => void;
}

interface MentionRequestOptions {
  client: ComposerClient;
  session: Session | undefined;
  draftSync: Pick<ReturnType<typeof usePromptDraftSync>, 'text' | 'focusWithCaret'>;
  textareaRef: RefObject<PromptSurfaceHandle | null>;
  slashMenu: ResettableMenu;
  mentionPalette: ResettableMenu;
  customMenu: ResettableMenu;
  addPromptReference: (reference: PromptReference) => void;
  updatePromptReference: (id: string, updater: (current: PromptReference) => PromptReference) => void;
}

/**
 * Handles queued mention requests (trigger insertion, agent session/profile
 * pickers) and menu-trigger helpers for the composer's `@` and `/` actions.
 */
export function useComposerMentionRequests({
  client,
  session,
  draftSync,
  textareaRef,
  slashMenu,
  mentionPalette,
  customMenu,
  addPromptReference,
  updatePromptReference,
}: MentionRequestOptions) {
  const insertMentionTrigger = (trigger: string): void => {
    const surface = textareaRef.current;
    const caret = surface?.getSelectionRange().start ?? draftSync.text.length;
    if (findMentionPaletteMatch(draftSync.text, caret) !== null) {
      mentionPalette.reset();
      surface?.focus();
      return;
    }
    const before = draftSync.text.slice(0, caret);
    const after = draftSync.text.slice(caret);
    const needsLeadingSpace = before !== '' && !/[\s([{'"`,]$/.test(before);
    const insert = `${needsLeadingSpace ? ' ' : ''}${trigger}`;
    customMenu.reset();
    mentionPalette.reset();
    draftSync.focusWithCaret(`${before}${insert}${after}`, before.length + insert.length);
  };

  const triggerMentionAtCursor = (): void => {
    insertMentionTrigger('@');
  };

  const [spawnAgentOpen, setSpawnAgentOpen] = useState(false);
  const [delegateSessionOpen, setDelegateSessionOpen] = useState(false);

  const insertMentionTriggerRef = useRef(insertMentionTrigger);
  insertMentionTriggerRef.current = insertMentionTrigger;
  const sessionCwdForMentions = session?.cwd;
  useEffect(() => {
    const handleRequests = (): void => {
      const requests = takePendingMentionRequests();
      for (const request of requests) {
        if (request.kind === 'trigger') {
          insertMentionTriggerRef.current(request.trigger ?? '@');
          continue;
        }
        if (request.mentionKind === 'agent-session' && request.sessionId === undefined) {
          setDelegateSessionOpen(true);
          continue;
        }
        if (request.mentionKind === 'agent-session' && request.sessionId !== undefined) {
          const sessionId = request.sessionId;
          const fallback = buildSessionAttachReference({
            id: sessionId,
            adapterId: '',
            ...(request.label !== undefined ? { title: request.label } : {}),
          });
          if (fallback !== null) addPromptReference(fallback);
          if (client.session !== undefined && fallback !== null) {
            void client
              .session(sessionId)
              .then((fetched) => {
                const ref = buildSessionAttachReference(fetched);
                if (ref !== null) {
                  updatePromptReference(fallback.id, (current) => ({
                    ...current,
                    name: ref.name,
                    detail: ref.detail,
                    adapterId: ref.adapterId,
                  }));
                }
              })
              .catch(() => {});
          }
          continue;
        }
        if (request.mentionKind === 'agent-profile' && request.profileId === undefined) {
          setSpawnAgentOpen(true);
          continue;
        }
        if (request.mentionKind === 'agent-profile' && request.profileId !== undefined) {
          const profileId = request.profileId;
          const catalog = client.coordinationCatalog;
          if (catalog === undefined) {
            setSpawnAgentOpen(true);
            continue;
          }
          void catalog(sessionCwdForMentions !== undefined ? { cwd: sessionCwdForMentions } : undefined)
            .then((res) => {
              const profile = res.entries.find((entry) => entry.id === profileId);
              if (profile !== undefined) {
                const reference = buildAgentProfileReference(profile);
                if (reference !== null) addPromptReference(reference);
                else setSpawnAgentOpen(true);
              } else {
                setSpawnAgentOpen(true);
              }
            })
            .catch(() => {
              setSpawnAgentOpen(true);
            });
        }
      }
    };
    handleRequests();
    return subscribeMentionRequests(handleRequests);
  }, [addPromptReference, client, sessionCwdForMentions, updatePromptReference]);

  const triggerSlashMenu = (): void => {
    const nextText = draftSync.text.startsWith('/') ? draftSync.text : `/${draftSync.text}`;
    slashMenu.reset();
    draftSync.focusWithCaret(nextText, nextText.length);
  };

  return {
    triggerMentionAtCursor,
    triggerSlashMenu,
    spawnAgentOpen,
    setSpawnAgentOpen,
    delegateSessionOpen,
    setDelegateSessionOpen,
  };
}
