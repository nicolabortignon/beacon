import {AlertDialog, DialogContainer} from '@react-spectrum/s2';
import {useBlocker, useRouter} from '@tanstack/react-router';
import {useEffect, useRef} from 'react';

export interface LeaveGuardProps {
  /** Whether going to another page now would lose something. */
  when: boolean;
  /** The question, e.g. "Leave without posting?" */
  title: string;
  /** What leaving would lose. */
  children: string;
  /** Once the reader has chosen to leave, just before they go. */
  onLeave: () => void;
}

/**
 * Asks before the app goes to another page while `when`: stay, or leave and lose what's at stake.
 * A question that no longer applies (the post went, or a file failed) goes away, leaving the
 * reader where they are. Closing or reloading the page is the browser's to ask about (see
 * useDraftAttachments). Only under the app's router: on its own, a component has nowhere to go.
 */
export function LeaveGuard(props: LeaveGuardProps) {
  const router = useRouter({warn: false}) as ReturnType<typeof useRouter> | null | undefined;
  return router ? <Blocker {...props} /> : null;
}

const everyPage = () => true;

function Blocker({when, title, children, onLeave}: LeaveGuardProps) {
  const blocker = useBlocker({
    shouldBlockFn: everyPage,
    disabled: !when,
    enableBeforeUnload: false,
    withResolver: true
  });
  const {status, reset} = blocker;

  useEffect(() => {
    if (!when && status === 'blocked') reset();
  }, [when, status, reset]);

  // Gone while asking (the post was deleted, say): nothing is left to lose, so the reader goes.
  const pending = useRef(blocker);
  useEffect(() => {
    pending.current = blocker;
  });
  useEffect(() => () => pending.current.proceed?.(), []);

  return (
    // Escape and Stay mean stay. Leave closes the dialog too, before its own handler runs (S2
    // closes first), so staying waits a moment: the first answer counts.
    <DialogContainer onDismiss={() => queueMicrotask(() => blocker.reset?.())}>
      {status === 'blocked' && (
        <AlertDialog
          title={title}
          variant="destructive"
          primaryActionLabel="Leave"
          cancelLabel="Stay"
          autoFocusButton="cancel"
          onPrimaryAction={() => {
            onLeave();
            blocker.proceed();
          }}>
          {children}
        </AlertDialog>
      )}
    </DialogContainer>
  );
}
