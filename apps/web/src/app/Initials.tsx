import {type InitialsHue, initialsHueFor} from '@beacon/tokens';
import {IconContext} from '@react-spectrum/s2';
import User from '@react-spectrum/s2/icons/User';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};

// A person's hue at step 300, with the initials at step 1100: at least 4.5:1 on every hue in light
// and dark (packages/tokens tests each one). The macro needs the names written out; the list is
// `initialsHues` in @beacon/tokens. Without an ID, and for the generic person, the circle is
// neutral grey.
const circle = style<{size: InitialsSize; hue?: InitialsHue}>({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  size: {
    size: {
      S: 20,
      M: 32,
      'card-S': 48,
      'card-M': 64,
      L: 80
    }
  },
  borderRadius: 'full',
  backgroundColor: {
    default: 'gray-200',
    hue: {
      red: 'red-300',
      orange: 'orange-300',
      yellow: 'yellow-300',
      chartreuse: 'chartreuse-300',
      celery: 'celery-300',
      green: 'green-300',
      seafoam: 'seafoam-300',
      turquoise: 'turquoise-300',
      cyan: 'cyan-300',
      blue: 'blue-300',
      indigo: 'indigo-300',
      purple: 'purple-300',
      fuchsia: 'fuchsia-300',
      magenta: 'magenta-300',
      pink: 'pink-300',
      cinnamon: 'cinnamon-300',
      brown: 'brown-300'
    }
  },
  font: {
    size: {
      S: 'ui',
      M: 'ui',
      'card-S': 'title',
      'card-M': 'title-lg',
      L: 'title-xl'
    }
  },
  // After `font`, which sets a colour of its own.
  color: {
    default: 'gray-800',
    hue: {
      red: 'red-1100',
      orange: 'orange-1100',
      yellow: 'yellow-1100',
      chartreuse: 'chartreuse-1100',
      celery: 'celery-1100',
      green: 'green-1100',
      seafoam: 'seafoam-1100',
      turquoise: 'turquoise-1100',
      cyan: 'cyan-1100',
      blue: 'blue-1100',
      indigo: 'indigo-1100',
      purple: 'purple-1100',
      fuchsia: 'fuchsia-1100',
      magenta: 'magenta-1100',
      pink: 'pink-1100',
      cinnamon: 'cinnamon-1100',
      brown: 'brown-1100'
    }
  },
  fontWeight: 'bold',
  userSelect: 'none',
  // The generic person's S2 icon takes the circle's text colour.
  '--iconPrimary': {type: 'fill', value: 'currentColor'}
});

// About 60% of the circle, as the initials are. S2's icon sizes stop at 22px, so the size goes
// through S2's own IconContext, the way S2 components size the icons in their slots.
const genericIcon = style<{size: InitialsSize}>({
  size: {
    size: {
      S: 12,
      M: 20,
      'card-S': 28,
      'card-M': 40,
      L: 48
    }
  }
});

const FIRST_LETTER = /\p{L}/u;
const LATIN = /\p{Script=Latin}/u;

/**
 * "Maya Lindqvist" → "ML"; one letter for a single name. Spectrum shows initials only for names in
 * Latin script, accented letters included: a word counts by its first letter, and a word whose
 * first letter is from another script (Chinese, Greek, Cyrillic…), or that has no letters (emoji),
 * is skipped. Null when no word is left, for the generic person instead.
 */
export function initialsOf(name: string): string | null {
  const letters = name
    .normalize('NFC')
    .split(/\s+/)
    .map(word => FIRST_LETTER.exec(word)?.[0])
    .filter((letter): letter is string => letter !== undefined && LATIN.test(letter));
  const first = letters[0];
  if (first === undefined) return null;
  const last = letters.length > 1 ? letters[letters.length - 1] : '';
  return (first + last).toUpperCase();
}

/**
 * S (20px) is for groups of people overlapping in a small space (`ui/PersonAvatarGroup`), M (32px)
 * for list rows and headers, L (80px) for a profile. `card-S` (48px) and `card-M` (64px) are the
 * sizes S2's `UserCard` gives its avatar at card sizes S, and M and L (at XL it's 80px, L).
 */
export type InitialsSize = 'S' | 'M' | 'card-S' | 'card-M' | 'L';

interface InitialsProps {
  name: string;
  /**
   * The person's account ID, which picks the colour of their circle from the Spectrum 2 palette,
   * the same everywhere. Without it, the circle is grey.
   */
  id?: string;
  /** S shows only the first initial: two letters of Switzer at 14px don't fit a 20px circle. */
  size?: InitialsSize;
}

/**
 * A person's initials in a coloured circle, for someone without a photo: `ui/PersonAvatar`'s
 * fallback, and only ever used through it. For a name without Latin letters, a generic person
 * (S2's `User` icon) on a neutral circle instead, as Spectrum's avatar guidance asks. Purely
 * decorative: the name is always shown next to it.
 */
export function Initials({name, id, size = 'M'}: InitialsProps) {
  const initials = initialsOf(name);
  if (initials === null) {
    return (
      <span aria-hidden="true" className={circle({size})}>
        <IconContext.Provider value={{styles: genericIcon({size})}}>
          <User />
        </IconContext.Provider>
      </span>
    );
  }
  const hue = id === undefined ? undefined : initialsHueFor(id);
  return (
    <span aria-hidden="true" data-hue={hue} className={circle({size, hue})}>
      {size === 'S' ? Array.from(initials)[0] : initials}
    </span>
  );
}
