/** Kept message text: long values are stored compressed, as a blob. */
import { compressText, decompressText } from '@dirijen/platform';

/** Below this, compression saves too little to be worth a blob. */
const MIN_COMPRESSED_CHARS = 1_024;

export const packText = (text: string): string | Uint8Array =>
  text.length < MIN_COMPRESSED_CHARS ? text : compressText(text);

export const unpackText = (stored: string | Uint8Array): string =>
  typeof stored === 'string' ? stored : decompressText(stored);
