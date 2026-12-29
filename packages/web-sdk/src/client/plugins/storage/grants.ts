/** Host-grant and denial epochs for plugin remote storage; no transport is owned here. */
export interface RemoteGrantLedger {
  readonly epoch: number;
  readonly denialError: unknown;
  refresh(): boolean;
  denyIfExplicit(error: unknown): boolean;
  assertWritable(): void;
}

/** Denials require an observed host revocation and regrant before any retry. */
export function createRemoteGrantLedger(options: {
  readonly portAvailable: () => boolean;
  readonly allowedRemote: () => boolean;
  readonly invalidate: () => void;
}): RemoteGrantLedger {
  let epoch = 0;
  let denied = false;
  let denialError: unknown;
  let revocationObserved = false;
  let hostAllowed = options.portAvailable() && options.allowedRemote();

  const invalidate = (): void => {
    epoch += 1;
    options.invalidate();
  };

  const refresh = (): boolean => {
    const allowed = options.portAvailable() && options.allowedRemote();
    if (allowed !== hostAllowed) {
      hostAllowed = allowed;
      invalidate();
      if (!allowed && denied) revocationObserved = true;
    }
    if (denied && !allowed) revocationObserved = true;
    if (denied && allowed && revocationObserved) {
      denied = false;
      denialError = undefined;
      revocationObserved = false;
      invalidate();
    }
    return allowed && !denied;
  };

  return {
    get epoch() {
      return epoch;
    },
    get denialError() {
      return denialError;
    },
    refresh,
    denyIfExplicit(error) {
      if (denied || typeof error !== 'object' || error === null) return false;
      const status = Reflect.get(error, 'status');
      if (status !== 401 && status !== 403) return false;
      denied = true;
      denialError = error;
      revocationObserved = !hostAllowed;
      invalidate();
      return true;
    },
    assertWritable() {
      if (refresh() || denialError === undefined) return;
      throw denialError;
    },
  };
}
