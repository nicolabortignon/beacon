import { describe, expect, it, vi } from 'vitest';
import { replaceSessionToken, type TokenReplacementDependencies } from './tokenReplacement';

function deps(overrides: Partial<TokenReplacementDependencies> = {}) {
  const steps: string[] = [];
  return {
    steps,
    currentToken: { current: 'old' as string | null },
    swapToken: vi.fn((previous: string, next: string) => {
      steps.push(`swap ${previous} → ${next}`);
    }),
    saveToken: vi.fn(async (token: string) => {
      steps.push(`save ${token}`);
    }),
    ...overrides,
  };
}

describe('replaceSessionToken', () => {
  it('puts the new token to use before storing it, so no answer about the old one can end the session meanwhile', async () => {
    const d = deps();
    expect(await replaceSessionToken('old', 'new', d)).toBe(true);
    expect(d.steps).toEqual(['swap old → new', 'save new']);
  });

  it('resolves only once the new token is stored', async () => {
    let finishSave = () => {};
    const d = deps({ saveToken: vi.fn(() => new Promise<void>((resolve) => (finishSave = resolve))) });
    let done = false;
    const replacing = replaceSessionToken('old', 'new', d).then(() => (done = true));
    await Promise.resolve();
    expect(d.swapToken).toHaveBeenCalledWith('old', 'new');
    expect(done).toBe(false);
    finishSave();
    await replacing;
    expect(done).toBe(true);
  });

  it('keeps using the new token when the Keychain refuses it: the old one no longer works', async () => {
    const d = deps({ saveToken: vi.fn(async () => Promise.reject(new Error('keychain'))) });
    expect(await replaceSessionToken('old', 'new', d)).toBe(true);
    expect(d.swapToken).toHaveBeenCalledWith('old', 'new');
  });

  it('neither uses nor stores the token when the session ended while the request was on its way', async () => {
    const d = deps({ currentToken: { current: null } });
    expect(await replaceSessionToken('old', 'new', d)).toBe(false);
    expect(d.swapToken).not.toHaveBeenCalled();
    expect(d.saveToken).not.toHaveBeenCalled();
  });

  it('makes the new token current at once, with the swap, not on the next render', async () => {
    let currentWhileSaving: string | null = null;
    const d = deps();
    d.saveToken = vi.fn(async () => {
      currentWhileSaving = d.currentToken.current;
    });
    await replaceSessionToken('old', 'new', d);
    expect(currentWhileSaving).toBe('new');
    expect(d.currentToken.current).toBe('new');
  });

  it('lets a second change right after the first replace the token the first gave', async () => {
    const d = deps();
    const first = replaceSessionToken('old', 'new', d);
    const second = replaceSessionToken('new', 'newer', d);
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(d.steps).toEqual(['swap old → new', 'save new', 'swap new → newer', 'save newer']);
    expect(d.currentToken.current).toBe('newer');
  });

  it('leaves a session that moved on to another token alone', async () => {
    const d = deps({ currentToken: { current: 'other' } });
    expect(await replaceSessionToken('old', 'new', d)).toBe(false);
    expect(d.steps).toEqual([]);
  });
});
