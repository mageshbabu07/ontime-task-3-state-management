const ID_RANDOM_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const MAX_UINT32 = 0x1_0000_0000;

function getCryptoApi(): Crypto {
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
    throw new Error(
      'Cryptographically secure random number generator (crypto.getRandomValues) is unavailable.'
    );
  }
  return cryptoApi;
}

/**
 * Generates an unbiased uniform random integer in [0, maxExclusive) using
 * crypto.getRandomValues() with rejection sampling (no Math.random fallback).
 */
export function secureRandomInt(maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0 || maxExclusive > MAX_UINT32) {
    throw new RangeError('maxExclusive must be an integer between 1 and 2^32.');
  }
  if (maxExclusive === 1) {
    return 0;
  }

  const cryptoApi = getCryptoApi();
  const buffer = new Uint32Array(1);
  const unbiasedLimit = Math.floor(MAX_UINT32 / maxExclusive) * maxExclusive;

  while (true) {
    cryptoApi.getRandomValues(buffer);
    const sample = buffer[0];
    if (sample < unbiasedLimit) {
      return sample % maxExclusive;
    }
  }
}

/**
 * Generates a fixed-length string from the given alphabet using CSPRNG.
 */
export function generateSecureToken(alphabet: string, length: number): string {
  if (!alphabet || alphabet.length === 0) {
    throw new RangeError('alphabet must not be empty.');
  }
  if (!Number.isInteger(length) || length < 0) {
    throw new RangeError('length must be a non-negative integer.');
  }

  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet[secureRandomInt(alphabet.length)];
  }
  return out;
}

/**
 * Generates a Firestore-compatible ID with a CSPRNG suffix.
 */
export function generateSecureId(
  prefix: string,
  nowMs: number = Date.now(),
  randomLength = 8
): string {
  return `${prefix}_${nowMs}_${generateSecureToken(ID_RANDOM_ALPHABET, randomLength)}`;
}
