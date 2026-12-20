/** What must be true of a spec before anything runs. */

import { AdapterInvalidError } from '@dirijen/protocol/adapter';
import * as v from 'valibot';
import type { AttentionSpec } from '../spec.ts';

const AdapterIdSchema = v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]*$/));
const AttentionSpecSchema = v.looseObject({
  structured: v.boolean(),
  onNoAnswer: v.optional(v.picklist(['deny', 'cancel', 'defer', 'allow_once'])),
});

/** C11 and the id shape: the two things that must be true before anything runs. */
export function validateSpec(spec: { id: string; attention?: AttentionSpec }): void {
  if (!v.safeParse(AdapterIdSchema, spec.id).success) {
    throw new AdapterInvalidError(
      `adapters.${spec.id}`,
      "id must be a lowercase slug — it is the binary name, lowercased (e.g. 'mytool')",
    );
  }
  const attention = spec.attention;
  if (attention !== undefined) {
    const parsed = v.safeParse(AttentionSpecSchema, attention);
    if (!parsed.success) {
      throw new AdapterInvalidError(
        `adapters.${spec.id}.attention`,
        parsed.issues[0]?.message ?? 'invalid attention spec',
      );
    }
    if (!attention.structured && attention.onNoAnswer === undefined) {
      throw new AdapterInvalidError(
        `adapters.${spec.id}.attention.onNoAnswer`,
        'required when attention.structured is false — a harness that cannot ask must deny or pre-authorise',
      );
    }
  }
}
