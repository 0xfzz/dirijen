/**
 * P3-4 strategic hook: declarative registry for issue-tracker and schedule
 * intake providers feeding normalized work items into coordination runs.
 */

export interface IntakeItem {
  readonly providerId: string;
  readonly externalId: string;
  readonly title: string;
  readonly body?: string;
  readonly url?: string;
  readonly cwd: string;
  readonly labels?: readonly string[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface IntakePollOptions {
  readonly limit?: number;
  readonly cursor?: string;
}

export interface IntakePollResult {
  readonly items: readonly IntakeItem[];
  readonly nextCursor?: string;
}

export interface IntakeProvider {
  readonly id: string;
  readonly displayName: string;
  poll(options?: IntakePollOptions): Promise<IntakePollResult>;
  acknowledge?(externalId: string, runId: string): Promise<void>;
}

export class IntakeProviderRegistry {
  readonly #providers = new Map<string, IntakeProvider>();

  register(provider: IntakeProvider): void {
    const id = provider.id.trim();
    if (id === '') throw new Error('intake provider id must be non-empty');
    if (this.#providers.has(id)) throw new Error(`intake provider "${id}" is already registered`);
    this.#providers.set(id, provider);
  }

  unregister(id: string): boolean {
    return this.#providers.delete(id);
  }

  get(id: string): IntakeProvider | undefined {
    return this.#providers.get(id);
  }

  list(): IntakeProvider[] {
    return [...this.#providers.values()];
  }

  async pollAll(options?: IntakePollOptions): Promise<IntakeItem[]> {
    const results = await Promise.all(this.list().map((provider) => provider.poll(options)));
    return results.flatMap((result) => result.items);
  }
}
