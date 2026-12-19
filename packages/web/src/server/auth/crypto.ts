/**
 * Cryptographic primitives for `@dirijen/web` authentication (scrypt KDF,
 * CSPRNG token generation, SHA-256 refresh-token hashing).
 */

import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const SCRYPT_KEY_BYTES = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 } as const;
const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Uint8Array,
  keylen: number,
  options: typeof SCRYPT_OPTS,
) => Promise<Buffer>;

export interface PasswordHasher {
  readonly saltBytes: number;
  hash(password: string, salt: Uint8Array): Promise<Uint8Array>;
  verify(password: string, salt: Uint8Array, expectedDigest: Uint8Array): Promise<boolean>;
}

export function randomTokenBytes(byteLength: number): Uint8Array {
  return randomBytes(byteLength);
}

export function randomBase64Url(byteLength: number): string {
  return randomBytes(byteLength).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hashPasswordAsync(password: string, salt: Uint8Array): Promise<Uint8Array> {
  return scryptAsync(password, salt, SCRYPT_KEY_BYTES, SCRYPT_OPTS);
}

export function createScryptPasswordHasher(): PasswordHasher {
  return {
    saltBytes: 16,
    hash: hashPasswordAsync,
    async verify(candidate: string, salt: Uint8Array, expectedDigest: Uint8Array): Promise<boolean> {
      if (candidate.length === 0 || candidate.length > 4096) return false;
      const candidateDigest = await hashPasswordAsync(candidate, salt);
      if (candidateDigest.length !== expectedDigest.length) return false;
      return timingSafeEqual(candidateDigest, expectedDigest);
    },
  };
}
