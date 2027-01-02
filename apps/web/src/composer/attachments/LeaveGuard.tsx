import {AlertDialog, DialogContainer} from '@react-spectrum/s2';
import {useBlocker, useRouter} from '@tanstack/react-router';
import {useCallback, useEffect, useRef, useState} from 'react';
import {askBeforeSigningOut, SIGN_OUT_WAITS_MS, settledWithin} from '../../lib/beforeSignOut';

const COPY = {
  post: {
    leave: 'Leave without posting?',
    signOut: 'Sign out without posting?',
    waiting: 'Your post will go once its files have uploaded.',
    lost: 'it won’t be posted.'
  },
  changes: {
    leave: 'Leave without saving?',
    signOut: 'Sign out without saving?',
    waiting: 'Your changes will be saved once your files have uploaded.',
    lost: 'they won’t be saved.'
  },
  message: {
    leave: 'Leave without sending?',
    signOut: 'Sign out without sending?',
    waiting: 'Your message and its files haven’t been sent.',
    lost: 'they’ll be discarded.'
  },
  edit: {
    leave: 'Discard changes?',
    signOut: 'Discard changes?',
    waiting: 'Your edit to this message hasn’t been saved.',
    lost: 'it’ll be discarded.'
  }
} as const;

export interface LeaveGuardProps {
  /**
   * What's waiting: a new post, changes to one, a chat message with files attached, or an edit of
   * a chat message that hasn't been saved.
   */
  what: keyof typeof COPY;
  /**
   * Whether something would be lost by going to another page, or signing out: a post or changes
   * waiting for their files, a chat message's files, or a chat message's unsaved edit.
   */
  when: boolean;
  /**
   * Which navigations ask: any, by default (a post's composer can go with a change of tab, such
   * as `?tab=about`), or only those to another path (a chat conversation, whose page has no tabs;
   * following a `#` link, such as "Skip to content", then never asks).
   */
  asksOn?: 'any' | 'path';
  /**
   * The wait is over and what was waiting is being saved: nothing new is asked (the files are
   * there), and a question already open waits, out of sight, for how the save ends.
   */
  settling?: boolean;
  /** When the wait is over: whether it failed (a file wasn't uploaded, or saving didn't work). */
  hasFailed: boolean;
  /**
   * Once the reader has chosen to go without it: gives it up, settling once what that clears
   * away (uploads deleted) is done. Signing out waits for that, a little.
   */
  onLeave: () => void | Promise<unknown>;
}

/**
 * While `when`, asks before the app goes to another page or signs out: go without what's waiting,
 * or stay. When the wait is over while it asks about another page, the reader goes on once what
 * was waiting has gone (posted or saved), and stays if it failed, to see why. Signing out only
 * ever follows a yes: a post just sent still needs the session, so the question simply closes.
 * Closing or reloading the page is the browser's to ask about (see useDraftAttachments). Only
 * under the app's router: on its own, a component has nowhere to go.
 */
export function LeaveGuard(props: LeaveGuardProps) {
  const router = useRouter({warn: false}) as ReturnType<typeof useRouter> | null | undefined;
  return router ? <Blocker {...props} /> : null;
}

const everyPage = () => true;

const anotherPath = ({current, next}: {current: {pathname: string}; next: {pathname: string}}) =>
  current.pathname !== next.pathname;

function Blocker({
  what,
  when,
  asksOn = 'any',
  settling = false,
  hasFailed,
  onLeave
}: LeaveGuardProps) {
  const copy = COPY[what];
  const {history} = useRouter();
  const blocker = useBlocker({
    shouldBlockFn: asksOn === 'path' ? anotherPath : everyPage,
    disabled: !when,
    enableBeforeUnload: false,
    withResolver: true
  });

  // A sign-out waiting for an answer: taken once, whatever the answer.
  const signOut = useRef<(() => void) | null>(null);
  const [isAskingToSignOut, setAskingToSignOut] = useState(false);
  const takeSignOut = useCallback(() => {
    const go = signOut.current;
    signOut.current = null;
    setAskingToSignOut(false);
    return go;
  }, []);
  useEffect(() => {
    if (!when) return;
    return askBeforeSigningOut(go => {
      signOut.current = go;
      setAskingToSignOut(true);
    });
  }, [when]);

  // The wait (and any save after it) is over while asking: to another page if what was waiting
  // has gone, or stay if it failed. No sign-out.
  useEffect(() => {
    if (when || settling) return;
    if (blocker.status === 'blocked') {
      if (hasFailed) blocker.reset();
      else blocker.proceed();
    }
    if (signOut.current) takeSignOut();
  }, [when, settling, hasFailed, blocker, takeSignOut]);

  // Gone while asking. Saved, or the post deleted: nothing is left to lose, so on they go. Sent
  // elsewhere meanwhile (to sign in, say): the old request no longer applies.
  const navigation = useRef(blocker);
  useEffect(() => {
    navigation.current = blocker;
  });
  useEffect(
    () => () => {
      signOut.current = null;
      const pending = navigation.current;
      if (pending.status !== 'blocked') return;
      if (history.location.pathname === pending.current.pathname) pending.proceed();
      else pending.reset();
    },
    [history]
  );

  return (
    // Escape, Stay and Cancel mean stay. Leave and Sign out close the dialog too, before their own
    // handlers run (S2 closes first), so staying waits a moment: the first answer counts.
    <DialogContainer
      onDismiss={() =>
        queueMicrotask(() => {
          blocker.reset?.();
          if (blocker.status !== 'blocked') takeSignOut();
        })
      }>
      {settling ? null : blocker.status === 'blocked' ? (
        <AlertDialog
          title={copy.leave}
          variant="destructive"
          primaryActionLabel="Leave"
          cancelLabel="Stay"
          autoFocusButton="cancel"
          onPrimaryAction={() => {
            takeSignOut();
            onLeave();
            blocker.proceed();
          }}>
          {`${copy.waiting} If you leave now, ${copy.lost}`}
        </AlertDialog>
      ) : isAskingToSignOut ? (
        <AlertDialog
          title={copy.signOut}
          variant="destructive"
          primaryActionLabel="Sign out"
          cancelLabel="Cancel"
          autoFocusButton="cancel"
          onPrimaryAction={() => {
            const go = takeSignOut();
            // The uploads are deleted first, while the session can still do it. A throw, even a
            // synchronous one, still signs out.
            void settledWithin(Promise.resolve().then(onLeave), SIGN_OUT_WAITS_MS).then(() => go?.());
          }}>
          {`${copy.waiting} If you sign out now, ${copy.lost}`}
        </AlertDialog>
      ) : null}
    </DialogContainer>
  );
}
