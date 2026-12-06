import type { UploadedAttachment } from '@dirijen/web-sdk';
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';

export interface AttachmentsApi {
  uploadAttachment(file: Blob, opts?: { name?: string; mediaType?: string }): Promise<UploadedAttachment>;
  deleteAttachment(id: string): Promise<void>;
  attachmentUrl(path: string): string;
}

export function createAttachmentsApi(transport: HttpTransport): AttachmentsApi {
  return {
    uploadAttachment: (file, opts = {}) => {
      const name = opts.name ?? ('name' in file && typeof file.name === 'string' ? file.name : undefined);
      const mediaType = opts.mediaType ?? (file.type || 'application/octet-stream');
      return transport.upload<UploadedAttachment>(`/api/attachments${query({ name })}`, file, mediaType);
    },
    deleteAttachment: (id) => transport.call('DELETE', `/api/attachments/${enc(id)}`),
    attachmentUrl: (path) => transport.tokenizedUrl(path),
  };
}
