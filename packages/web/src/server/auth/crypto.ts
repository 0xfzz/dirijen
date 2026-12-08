/**
 * Cryptographic primitives for `@dirijen/web` authentication (scrypt KDF,
 * CSPRNG token generation, SHA-256 refresh-token hashing).
 */

import { createHash, scrypt, timingSafeEqual } from 'node:crypto';

const SCRYPT_KEY_BYTES = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 } as const;

export interface PasswordHasher {
  readonly saltBytes: number;
  hash(password: string, salt: Uint8Array): Promise<Uint8Array>;
  verify(password: string, salt: Uint8Array, expectedDigest: Uint8Array): Promise<boolean>;
}

export function randomTokenBytes(byteLength: number): Uint8Array {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function randomBase64Url(byteLength: number): string {
  return Buffer.from(randomTokenBytes(byteLength)).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hashPasswordAsync(password: string, salt: Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEY_BYTES, SCRYPT_OPTS, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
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
