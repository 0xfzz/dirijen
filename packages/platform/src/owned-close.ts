export interface OwnedCloseStep {
  readonly name: string;
  readonly close: () => unknown | Promise<unknown>;
}

export interface OwnedCloseOptions {
  readonly firstError?: unknown;
  readonly stepTimeoutMs?: number;
  readonly label?: string;
}

const DEFAULT_STEP_TIMEOUT_MS = 30_000;

/** Close owned resources in dependency order, attempting every step and preserving every failure. */
export async function closeOwnedResources(
  resources: readonly OwnedCloseStep[],
  options: OwnedCloseOptions = {},
): Promise<void> {
  const timeoutMs = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) {
    throw new RangeError('close step timeout must be a positive finite millisecond value');
  }
  const failures: unknown[] = 'firstError' in options ? [options.firstError] : [];
  for (const resource of resources) {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve().then(resource.close),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(
            () => reject(new Error(`${resource.name} close exceeded ${timeoutMs}ms`)),
            timeoutMs,
          );
        }),
      ]);
    } catch (error) {
      failures.push(error);
    } finally {
      if (deadline !== undefined) clearTimeout(deadline);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    const primary = failures[0];
    const detail = primary instanceof Error ? primary.message : String(primary);
    throw new AggregateError(failures, `${options.label ?? 'owned close'} failed: ${detail}`, {
      cause: primary,
    });
  }
}
