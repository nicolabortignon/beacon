import {afterEach, describe, expect, it, vi} from 'vitest';
import {askBeforeSigningOut, type SignOutQuestion, signOutWhenReady} from './beforeSignOut';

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
