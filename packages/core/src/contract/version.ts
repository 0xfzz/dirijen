/**
 * The contract major version (ch. 8 §8.11).
 *
 * The major is about *semantics*, not fields:
 *   - new event types           -> minor  (consumers MUST ignore unknown types)
 *   - changed fixed semantics   -> major
 *   - an adapter states `contract`; core refuses a mismatch, never guesses.
 */
// v2: the `rate_limit` event was renamed to `quota`, and `AdapterInfo`
// gained required `quota`/`effort` shapes — a consumer written against v1
// silently stops receiving quota readings, which is a semantic break.
export const CONTRACT_VERSION = 2;

export type ContractVersion = typeof CONTRACT_VERSION;
