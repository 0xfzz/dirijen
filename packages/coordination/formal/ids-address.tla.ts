/**
 * DIRECT — exercises the pure address/slug rules extracted from
 * `packages/coordination/src/ids.ts` into `packages/coordination/src/address.ts`
 * (`participantAddress`, `channelAddress`, `isChannelAddress`) and re-exported
 * unchanged by `ids.ts`.
 *
 * State: `slugProbe` selects one channel-slug input; `addressProbe` selects one
 * address string.
 * Actions: `chooseSlug`, `chooseAddress`.
 * Bounds: 12 literal slug probes (boundary lengths 1/128/129, whitespace,
 * prefix stripping, illegal punctuation) and 5 address probes.
 * Properties: `channelAddress` trims or strips one `channel:` prefix and emits
 * `channel:<slug>`, accepts exactly `[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}`, rejects
 * everything else; `participantAddress` always yields `agent:<id>`;
 * `isChannelAddress` matches only the `channel:` prefix. Random id generators
 * `new*Id` use `node:crypto` and `Date.now` non-deterministic entropy and are
 * intentionally excluded.
 * Exclusions: random token values/uniqueness of `newParticipantId`,
 * `newMessageId`, `newLeaseId`, `newWorkspaceId`; caller-side id parsing.
 * @covers packages/coordination/src/ids.ts packages/coordination/src/address.ts
 */
import { channelAddress, isChannelAddress, participantAddress } from '../src/address.ts';
import type { ParticipantId } from '../src/types.ts';

type SlugProbe =
  | 'alpha'
  | 'channel:alpha'
  | ' channel: alpha '
  | '  staff-1  '
  | 'A.b_c-d'
  | 'a'
  | 'long_128'
  | 'long_129'
  | 'bad slug'
  | ''
  | 'channel:'
  | 'channel:channel:alpha'
  | '-leading'
  | 'a_b.c-d';

type AddressProbe = 'agent:p1' | 'channel:alpha' | 'alpha' | 'channel:' | 'agent:';

let slugProbe: SlugProbe = 'alpha';
let addressProbe: AddressProbe = 'agent:p1';

export const chooseSlug = (next: SlugProbe) => {
  slugProbe = next;
};

export const chooseAddress = (next: AddressProbe) => {
  addressProbe = next;
};

const longSlug = 'a'.repeat(128);
const tooLongSlug = 'a'.repeat(129);

const slugText = (probe: SlugProbe): string => {
  if (probe === 'long_128') return longSlug;
  if (probe === 'long_129') return tooLongSlug;
  return probe;
};

const slugOracle = (
  input: string,
): { readonly ok: true; readonly expected: string } | { readonly ok: false } => {
  const cleaned = input.startsWith('channel:') ? input.slice('channel:'.length).trim() : input.trim();
  const valid = cleaned.length >= 1 && cleaned.length <= 128 && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(cleaned);
  return valid ? { ok: true, expected: `channel:${cleaned}` } : { ok: false };
};

const slugOutcome = (): boolean => {
  const input = slugText(slugProbe);
  const oracle = slugOracle(input);
  try {
    const address = channelAddress(input);
    return oracle.ok && address === oracle.expected;
  } catch {
    return !oracle.ok;
  }
};

export const channelAddressMatchesSlugOracle = () => slugOutcome();

export const participantAddressAlwaysPrefixesAgent = () =>
  participantAddress('p1' as ParticipantId) === 'agent:p1' &&
  participantAddress('p_abc_123' as ParticipantId) === 'agent:p_abc_123';

export const channelPrefixPredicateMatchesOracle = () =>
  isChannelAddress(addressProbe) === addressProbe.startsWith('channel:');

export const channelLengthBoundaryIsInclusive = () => {
  const max = channelAddress(longSlug);
  let rejected = false;
  try {
    channelAddress(tooLongSlug);
  } catch {
    rejected = true;
  }
  return max === `channel:${longSlug}` && rejected;
};
