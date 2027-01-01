// Posting waits for uploads (the plan): Post pressed while attachments are still uploading holds the
// post, says so once, and sends it by itself once the last upload has finished. An upload that fails
// ends the wait: its tile says why, and the person retries or removes it and presses Post again.
//
// The post goes out one render after the last upload finishes, through the `send` given then. By
// that time the composer's own `send` has caught up with the finished uploads, so the post includes
// every attachment, whatever order the composer's effects run in.

import { useCallback, useEffect, useRef, useState } from 'react';

export const UPLOAD_WAIT_MESSAGE = 'Your post will be sent once the uploads finish.';

export interface UploadWaitOptions {
  /** Attachments still on their way: preparing, waiting or uploading. */
  readonly uploadsLeft: number;
  /** An upload has failed. */
  readonly uploadFailed: boolean;
  /** Sends the post as it is now. */
  readonly send: () => void;
  /** Reads a message out to screen readers. */
  readonly announce: (message: string) => void;
}

export interface UploadWait {
  /** The post is waiting for uploads: Post shows it's busy. */
  readonly waiting: boolean;
  /** Post pressed: true when the post can go now; false when it waits, to be sent once the uploads finish. */
  readyToSend(): boolean;
  /** The post can't be sent after all: the wait ends. */
  stop(): void;
}

type Phase = 'idle' | 'waiting' | 'due';

export function useUploadWait({ uploadsLeft, uploadFailed, send, announce }: UploadWaitOptions): UploadWait {
  const [phase, setPhase] = useState<Phase>('idle');
  // Read by callbacks and effects, which outlive the render that made them.
  const latest = useRef({ uploadsLeft, phase, send, announce });
  useEffect(() => {
    latest.current = { uploadsLeft, phase, send, announce };
  });

  useEffect(() => {
    if (phase !== 'waiting') return;
    if (uploadFailed) setPhase('idle');
    else if (uploadsLeft === 0) setPhase('due');
  }, [phase, uploadsLeft, uploadFailed]);

  useEffect(() => {
    if (phase !== 'due') return;
    setPhase('idle');
    latest.current.send();
  }, [phase]);

  const readyToSend = useCallback((): boolean => {
    const current = latest.current;
    if (current.uploadsLeft === 0) {
      setPhase('idle');
      return true;
    }
    if (current.phase === 'idle') current.announce(UPLOAD_WAIT_MESSAGE);
    setPhase('waiting');
    return false;
  }, []);

  const stop = useCallback(() => setPhase('idle'), []);

  return { waiting: phase !== 'idle', readyToSend, stop };
}
