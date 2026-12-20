/** A wire failure, carrying the status and core's own code so the UI can branch. */
export class WireError extends Error {
  readonly status: number;
  readonly code: string;
  readonly hint: string | undefined;

  constructor(status: number, code: string, message: string, hint?: string) {
    super(message);
    this.name = 'WireError';
    this.status = status;
    this.code = code;
    this.hint = hint;
  }

  /** A 401 means authentication is required or the session expired. */
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}
