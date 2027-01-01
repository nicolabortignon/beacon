import { describe, expect, it } from 'vitest';
import { newIdempotencyKey } from './idempotency';

describe('newIdempotencyKey', () => {
  it('is 1–64 visible ASCII characters: the time, then 128 random bits', () => {
    const key = newIdempotencyKey(
      (count) => Uint8Array.from({ length: count }, (_, index) => index * 17),
      () => Date.parse('2026-12-31T12:00:00Z'),
    );
    expect(key).toBe(`${Date.parse('2026-12-31T12:00:00Z').toString(36)}-00112233445566778899aabbccddeeff`);
    expect(key).toMatch(/^[\x21-\x7e]{1,64}$/);
  });

  it('differs between composer sessions', () => {
    const keys = new Set(Array.from({ length: 50 }, () => newIdempotencyKey()));
    expect(keys.size).toBe(50);
  });
});
