import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useCallback, useState} from 'react';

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
 * notice when its message changes.
 */
export function LiveRegion({message}: {message: string}) {
  return (
    <div role="status" aria-live="polite" data-live-region="attachments" className={visuallyHidden}>
      {message}
    </div>
  );
}
