// Which Spectrum 2 hue a person's initials are set on. Web (`Initials`) and mobile (`Avatar`) both
// use this, so a person has the same colour everywhere, on every device, for good.

import { initialsHues, type InitialsHue } from './generated/spectrum';

/** FNV-1a (32-bit) over the text's UTF-16 code units: tiny, fast, and the same on every engine. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * The hue for a person's initials, picked from their account ID: always the same hue for the same
 * ID. Pass the account ID, not the name: names change and can be shared.
 */
export function initialsHueFor(id: string): InitialsHue {
  return initialsHues[fnv1a(id) % initialsHues.length] ?? 'blue';
}
