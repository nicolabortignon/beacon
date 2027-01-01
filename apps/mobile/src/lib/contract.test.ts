import type { components } from '@beacon/api';
import { describe, expect, it } from 'vitest';
import { contractPath, type RequestJson, type ResponseJson } from './contract';

type Schemas = components['schemas'];

/** True only when `A` and `B` are the same type. */
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const sameType = <A, B>(same: Same<A, B>) => same;

describe('contractPath', () => {
  it('gives a path the contract defines, with its parameters filled in and encoded', () => {
    expect(contractPath('/auth/login')).toBe('/auth/login');
    expect(contractPath('/users/{id}', { id: 'a/b c' })).toBe('/users/a%2Fb%20c');
    expect(contractPath('/me/sessions/{id}', { id: '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d' })).toBe('/me/sessions/0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d');
  });

  it('only accepts paths in the contract, with every parameter (checked by npm run typecheck)', () => {
    // @ts-expect-error: not a path in the contract.
    expect(contractPath('/user')).toBe('/user');
    // @ts-expect-error: the path needs its id.
    expect(contractPath('/users/{id}')).toBe('/users/');
  });
});

describe('contract body types', () => {
  it('are the generated request and response schemas (checked by npm run typecheck)', () => {
    expect(sameType<RequestJson<'/auth/login', 'post'>, Schemas['LoginRequest']>(true)).toBe(true);
    expect(sameType<ResponseJson<'/auth/login', 'post'>, Schemas['AuthResponse']>(true)).toBe(true);
    expect(sameType<ResponseJson<'/users', 'get'>, Schemas['UserPage']>(true)).toBe(true);
    expect(sameType<RequestJson<'/users/me', 'patch'>, Schemas['ProfileUpdate']>(true)).toBe(true);
  });
});
