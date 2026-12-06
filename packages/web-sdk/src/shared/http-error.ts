/**
 * HTTP error type shared by the kernel and plugins.
 *
 * This lives in `shared/` so `plugins/` never has a runtime dependency on
 * `server/`: both halves point inward at this neutral contract.
 */

/** A failure with an HTTP status attached. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly hint: string | undefined;
  readonly headers: Record<string, string> | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    hint?: string,
    headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.hint = hint;
    this.headers = headers;
  }
}
