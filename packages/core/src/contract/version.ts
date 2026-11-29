/**
 * The contract major version (ch. 8 §8.11).
 *
 * The major is about *semantics*, not fields:
 *   - new event types           -> minor  (consumers MUST ignore unknown types)
 *   - changed fixed semantics   -> major
 *   - an adapter states `contract`; core refuses a mismatch, never guesses.
 */
export const CONTRACT_VERSION = 1;

export type ContractVersion = typeof CONTRACT_VERSION;
