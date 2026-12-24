/**
 * Pure address helpers shared by ids/token generation and import-safe modules.
 *
 * Kept free of `node:crypto` so pure policy modules (broker params/dispatch,
 * recipes)` can be imported and model-checked without Node-only built-ins.
 */
import type { Address, ParticipantId } from './types.ts';

export function participantAddress(id: ParticipantId): Address {
  return `agent:${id}` as Address;
}

const CHANNEL_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function channelAddress(slug: string): Address {
  const cleaned = slug.startsWith('channel:') ? slug.slice('channel:'.length).trim() : slug.trim();
  if (!CHANNEL_SLUG_RE.test(cleaned)) {
    throw new Error(`invalid channel slug '${slug}'`);
  }
  return `channel:${cleaned}` as Address;
}

export function isChannelAddress(address: string): boolean {
  return address.startsWith('channel:');
}
