import { resolveAttachmentMediaType, type UploadedAttachment } from '../../contracts/index.ts';
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';
import { uploadedAttachmentDecoder } from '../runtime/wire-core-schemas.ts';
import { decodeVoid } from '../runtime/wire-decode.ts';
import { apiCall } from './call.ts';

export interface AttachmentsApi {
  uploadAttachment(
    file: Blob,
    opts?: { name?: string; mediaType?: string; sessionId?: string },
  ): Promise<UploadedAttachment>;
  deleteAttachment(id: string): Promise<void>;
  attachmentUrl(path: string): string;
}

export function createAttachmentsApi(transport: HttpTransport): AttachmentsApi {
  return {
    uploadAttachment: (file, opts = {}) => {
      const name = opts.name ?? ('name' in file && typeof file.name === 'string' ? file.name : undefined);
      const rawType = opts.mediaType ?? file.type;
      const baseType = rawType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
      const mediaType =
        baseType && baseType !== 'application/octet-stream'
          ? rawType
          : resolveAttachmentMediaType(rawType, name);
      return transport.upload<UploadedAttachment>(
        `/api/attachments${query({ name, sessionId: opts.sessionId })}`,
        file,
        mediaType,
        { decode: uploadedAttachmentDecoder },
      );
    },
    deleteAttachment: (id) =>
      apiCall(transport, { method: 'DELETE', path: `/api/attachments/${enc(id)}`, decode: decodeVoid }),
    attachmentUrl: (path) => transport.tokenizedUrl(path),
  };
}
