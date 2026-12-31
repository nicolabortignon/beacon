// Keys for the `Idempotency-Key` header: one per composer session, so a post sent again after a
// lost answer comes back as the original instead of a duplicate. Pure apart from the default
// randomness, so it can be unit-tested in Node.

/** Random bytes from the platform when it offers them; Hermes may not, and keys needn't be secret. */
function defaultRandomBytes(count: number): Uint8Array {
  const bytes = new Uint8Array(count);
  const crypto = (globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array } }).crypto;
  if (typeof crypto?.getRandomValues === 'function') return crypto.getRandomValues(bytes);
  for (let index = 0; index < count; index++) bytes[index] = Math.floor(Math.random() * 256);
  return bytes;
}

/**
 * The time in base 36, then 128 random bits in hex: 1–64 visible ASCII characters, as the server
 * requires, and unique per person in practice.
 */
export function newIdempotencyKey(randomBytes: (count: number) => Uint8Array = defaultRandomBytes, now: () => number = Date.now): string {
  const hex = Array.from(randomBytes(16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${now().toString(36)}-${hex}`;
}
