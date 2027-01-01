import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useCallback, useEffect, useState} from 'react';

/** A new region gets this long before its first message: Safari misses one that comes sooner. */
const FIRST_MESSAGE_MS = 150;

const visuallyHidden = style({
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap'
});

/** A message for screen readers, and a way to say the next one. */
export function useAnnouncer() {
  const [message, setMessage] = useState('');
  const announce = useCallback((next: string) => setMessage(next), []);
  return {message, announce};
}

/**
 * Where the composer's uploads are announced, politely: it's always there, so screen readers
 * notice when its message changes. It stays quiet for its first moment, then says the latest.
 */
export function LiveRegion({message}: {message: string}) {
  const [isReady, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), FIRST_MESSAGE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div
      role="status"
      aria-live="polite"
      data-live-region="attachments"
      // React Aria keeps regions marked this way heard when a modal hides the rest of the page.
      data-live-announcer="true"
      className={visuallyHidden}>
      {isReady ? message : ''}
    </div>
  );
}
