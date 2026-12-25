/**
 * Shared file-failure → HTTP error mapping used by session file routes.
 */

import { HttpError } from '../http.ts';
import { type FileFailure, statusForFileCode } from './files.ts';

export function fileFailureToHttpError(result: FileFailure): HttpError {
  return new HttpError(statusForFileCode(result.code), result.code.toUpperCase(), result.message);
}

export function throwFileFailure(result: FileFailure): never {
  throw fileFailureToHttpError(result);
}
