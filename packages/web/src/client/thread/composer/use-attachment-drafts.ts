import { type ClipboardEvent, type DragEvent, useCallback, useEffect, useRef, useState } from 'react';
import { isImageAttachment } from '@/components/attachment-strip.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import type { UploadedAttachment } from '../../../shared/api.ts';
import type { AttachmentsApi } from '../../lib/api.ts';
import type { Availability } from '../controls/capability.ts';
import { refusalOf } from '../controls/refusal.tsx';

export interface DraftAttachment {
  key: string;
  name: string;
  mediaType: string;
  size: number;
  localPreviewUrl?: string | undefined;
  uploaded?: UploadedAttachment | undefined;
  uploading: boolean;
  error?: string | undefined;
}

export function useAttachmentDrafts(
  client: Pick<AttachmentsApi, 'uploadAttachment' | 'deleteAttachment'>,
  sessionId: string,
  imagesAvail: Availability,
  onClearError?: () => void,
) {
  const toast = useToast();
  const [drafts, setDrafts] = useState<DraftAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);

  const dragDepthRef = useRef(0);
  const nextDraftKeyRef = useRef(0);
  const activeDraftKeysRef = useRef(new Set<string>());
  const draftsRef = useRef<DraftAttachment[]>([]);
  draftsRef.current = drafts;

  useEffect(() => {
    void sessionId;
    const activeKeys = activeDraftKeysRef.current;
    return () => {
      for (const draft of draftsRef.current) {
        if (draft.localPreviewUrl) URL.revokeObjectURL(draft.localPreviewUrl);
        if (draft.uploaded?.id) void client.deleteAttachment(draft.uploaded.id).catch(() => {});
      }
      activeKeys.clear();
      setDrafts([]);
      dragDepthRef.current = 0;
      setDragOver(false);
    };
  }, [client, sessionId]);

  const stageFiles = useCallback(
    (rawFiles: Iterable<File>): void => {
      const files = [...rawFiles];
      if (files.length === 0) return;

      if (!imagesAvail.available) {
        toast.push(imagesAvail.reason ?? 'This harness does not accept attachments.', 'warning');
        return;
      }

      onClearError?.();
      for (const file of files) {
        nextDraftKeyRef.current += 1;
        const key = `draft_${nextDraftKeyRef.current}`;
        const mediaType = file.type || 'application/octet-stream';
        const fallbackExt = mediaType.startsWith('image/') ? `.${mediaType.split('/')[1] || 'png'}` : '';
        const name = file.name && file.name.trim() !== '' ? file.name : `attachment${fallbackExt}`;
        const localPreviewUrl = isImageAttachment({ name, mediaType })
          ? URL.createObjectURL(file)
          : undefined;

        activeDraftKeysRef.current.add(key);
        setDrafts((current) => [
          ...current,
          {
            key,
            name,
            mediaType,
            size: file.size,
            localPreviewUrl,
            uploading: true,
          },
        ]);

        void client
          .uploadAttachment(file, { name, mediaType })
          .then((uploaded) => {
            if (!activeDraftKeysRef.current.has(key)) {
              void client.deleteAttachment(uploaded.id).catch(() => {});
              return;
            }
            setDrafts((current) =>
              current.map((item) =>
                item.key === key
                  ? {
                      ...item,
                      name: uploaded.name,
                      mediaType: uploaded.mediaType,
                      size: uploaded.size,
                      uploaded,
                      uploading: false,
                    }
                  : item,
              ),
            );
          })
          .catch((error: unknown) => {
            const message = refusalOf(error).message;
            setDrafts((current) =>
              current.map((item) =>
                item.key === key ? { ...item, uploading: false, error: message } : item,
              ),
            );
          });
      }
    },
    [client, imagesAvail.available, imagesAvail.reason, onClearError, toast],
  );

  const removeDraft = useCallback(
    (key: string): void => {
      activeDraftKeysRef.current.delete(key);
      const target = draftsRef.current.find((item) => item.key === key);
      if (target?.localPreviewUrl) URL.revokeObjectURL(target.localPreviewUrl);
      if (target?.uploaded?.id) void client.deleteAttachment(target.uploaded.id).catch(() => {});
      setDrafts((current) => current.filter((item) => item.key !== key));
    },
    [client],
  );

  const consumeSubmittedDrafts = useCallback((submittedKeys: ReadonlySet<string>): void => {
    setDrafts((current) =>
      current.filter((item) => {
        if (!submittedKeys.has(item.key)) return true;
        activeDraftKeysRef.current.delete(item.key);
        if (item.localPreviewUrl) URL.revokeObjectURL(item.localPreviewUrl);
        return false;
      }),
    );
  }, []);

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>): void => {
      const items = event.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (const item of items) {
        if (item.kind === 'file') {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length === 0) return;
      if (!event.clipboardData.getData('text/plain')) {
        event.preventDefault();
      }
      stageFiles(files);
    },
    [stageFiles],
  );

  const handleDragEnter = useCallback((event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragOver(true);
  }, []);

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>): void => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = imagesAvail.available ? 'copy' : 'none';
    },
    [imagesAvail.available],
  );

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>): void => {
      if (!event.dataTransfer?.files || event.dataTransfer.files.length === 0) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragOver(false);
      stageFiles(event.dataTransfer.files);
    },
    [stageFiles],
  );

  const readyAttachments = drafts.filter(
    (item): item is DraftAttachment & { uploaded: UploadedAttachment } =>
      item.uploaded !== undefined && !item.error,
  );
  const uploadingAny = drafts.some((item) => item.uploading);
  const hasAttachmentErrors = drafts.some((item) => item.error !== undefined);

  return {
    drafts,
    dragOver,
    readyAttachments,
    uploadingAny,
    hasAttachmentErrors,
    stageFiles,
    removeDraft,
    consumeSubmittedDrafts,
    handlePaste,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  };
}
