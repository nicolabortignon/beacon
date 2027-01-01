// Work on the page that signing out would lose (a post waiting for its files) gets to ask the
// reader first. See composer/attachments/LeaveGuard.tsx.

/** Asks the reader whether to sign out anyway; calls `signOut` if they do, or once it's done. */
export type SignOutQuestion = (signOut: () => void) => void;

const questions = new Set<SignOutQuestion>();

/** Puts `question` to anyone signing out, until the returned function is called. */
export function askBeforeSigningOut(question: SignOutQuestion): () => void {
  questions.add(question);
  return () => {
    questions.delete(question);
  };
}

/** Signs out now or, with work waiting on the page, once the reader agrees (or it's done). */
export function signOutWhenReady(signOut: () => void): void {
  const [question] = questions;
  if (question) question(signOut);
  else signOut();
}
