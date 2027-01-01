// Work on the page that signing out would lose (a post waiting for its files) gets to ask the
// reader first. See composer/attachments/LeaveGuard.tsx.

/**
 * Asks the reader whether to sign out anyway, and calls `signOut` only if they say yes. If the
 * wait ends first, the question closes and nothing happens: the reader signs out again if they
 * still want to.
 */
export type SignOutQuestion = (signOut: () => void) => void;

/**
 * How long signing out waits for what the reader gave up to be cleared away (uploads deleted,
 * while the session can still do it). No longer: a slow server doesn't keep anyone signed in.
 */
export const SIGN_OUT_WAITS_MS = 2000;

/** Settles when `work` does, or after `ms`, whichever is first. Never fails. */
export function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(done, done);
  });
}

const questions = new Set<SignOutQuestion>();

/** Puts `question` to anyone signing out, until the returned function is called. */
export function askBeforeSigningOut(question: SignOutQuestion): () => void {
  questions.add(question);
  return () => {
    questions.delete(question);
  };
}

/**
 * Signs out now or, with work waiting on the page, asks about each in turn and signs out only
 * after a yes to all of them (skipping any that stopped waiting meanwhile). A no, or a wait that
 * ends while asking, leaves the reader signed in.
 */
export function signOutWhenReady(signOut: () => void): void {
  const waiting = [...questions];
  const next = () => {
    const question = waiting.shift();
    if (!question) signOut();
    else if (questions.has(question)) question(next);
    else next();
  };
  next();
}
