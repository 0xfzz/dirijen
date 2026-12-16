/** What must be true of a spec before anything runs. */
import { AdapterInvalidError } from '@dirijen/protocol/adapter';
import type { AttentionSpec } from '../spec.ts';

/** C11 and the id shape: the two things that must be true before anything runs. */
export function validateSpec(spec: { id: string; attention?: AttentionSpec }): void {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(spec.id)) {
    throw new AdapterInvalidError(
      `adapters.${spec.id}`,
      "id must be a lowercase slug — it is the binary name, lowercased (e.g. 'mytool')",
    );
  }
  const attention = spec.attention;
  if (attention && !attention.structured && attention.onNoAnswer === undefined) {
    throw new AdapterInvalidError(
      `adapters.${spec.id}.attention.onNoAnswer`,
      'required when attention.structured is false — a harness that cannot ask must deny or pre-authorise',
    );
  }
}
