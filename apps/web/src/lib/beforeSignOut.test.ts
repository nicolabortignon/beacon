import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  askBeforeSigningOut,
  type SignOutQuestion,
  settledWithin,
  signOutWhenReady
} from './beforeSignOut';

const withdrawals: (() => void)[] = [];
afterEach(() => {
  for (const withdraw of withdrawals.splice(0)) withdraw();
});

/** A question that records being asked, and keeps the reader's yes for the test to give. */
function question(name: string, asked: string[]) {
  let yes: (() => void) | null = null;
  const ask: SignOutQuestion = signOut => {
    asked.push(name);
    yes = signOut;
  };
  const withdraw = askBeforeSigningOut(ask);
  withdrawals.push(withdraw);
  return {withdraw, sayYes: () => yes?.()};
}

describe('signOutWhenReady', () => {
  it('signs out at once when nothing on the page is waiting', () => {
    const signOut = vi.fn();

    signOutWhenReady(signOut);

    expect(signOut).toHaveBeenCalledOnce();
  });

  it('asks everything waiting, in turn, and signs out after the last yes', () => {
    const asked: string[] = [];
    const post = question('post', asked);
    const changes = question('changes', asked);
    const signOut = vi.fn();

    signOutWhenReady(signOut);
    expect(asked).toEqual(['post']);

    post.sayYes();
    expect(asked).toEqual(['post', 'changes']);
    expect(signOut).not.toHaveBeenCalled();

    changes.sayYes();
    expect(signOut).toHaveBeenCalledOnce();
  });

  it('doesn’t sign out without a yes', () => {
    const asked: string[] = [];
    question('post', asked);
    question('changes', asked);
    const signOut = vi.fn();

    signOutWhenReady(signOut);

    expect(asked).toEqual(['post']);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('skips what stopped waiting while an earlier question was open', () => {
    const asked: string[] = [];
    const post = question('post', asked);
    const changes = question('changes', asked);
    const signOut = vi.fn();

    signOutWhenReady(signOut);
    changes.withdraw();
    post.sayYes();

    expect(asked).toEqual(['post']);
    expect(signOut).toHaveBeenCalledOnce();
  });
});

describe('settledWithin', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Whether `promise` has settled by now. */
  async function hasSettled(promise: Promise<unknown>): Promise<boolean> {
    let settled = false;
    promise.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    return settled;
  }

  it('is done when the work is, done or failed', async () => {
    vi.useFakeTimers();
    let finish = () => {};
    const work = new Promise<void>(resolve => (finish = resolve));
    const waited = settledWithin(work, 2000);
    expect(await hasSettled(waited)).toBe(false);

    finish();

    expect(await hasSettled(waited)).toBe(true);
    expect(await hasSettled(settledWithin(Promise.reject(new Error('refused')), 2000))).toBe(true);
  });

  it('is done when the time is up, whatever the work', async () => {
    vi.useFakeTimers();
    const waited = settledWithin(new Promise(() => {}), 2000);

    await vi.advanceTimersByTimeAsync(1999);
    expect(await hasSettled(waited)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await hasSettled(waited)).toBe(true);
  });
});
