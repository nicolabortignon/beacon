import {type InitialsHue, initialsHueFor} from '@beacon/tokens';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};

// A person's hue at step 300, with the initials at step 1100: at least 4.5:1 on every hue in light
// and dark (packages/tokens tests each one). The macro needs the names written out; the list is
// `initialsHues` in @beacon/tokens. Without an ID, the circle is neutral grey.
const circle = style<{size: 'M' | 'L'; hue?: InitialsHue}>({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  size: {
    size: {
      M: 32,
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
      M: 'ui',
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
  userSelect: 'none'
});

/** "Maya Lindqvist" → "ML"; one letter for a single name. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters.map(word => [...(word ?? '')][0]?.toUpperCase() ?? '').join('');
}

interface InitialsProps {
  name: string;
  /**
   * The person's account ID, which picks the colour of their circle from the Spectrum 2 palette,
   * the same everywhere. Without it, the circle is grey.
   */
  id?: string;
  size?: 'M' | 'L';
}

/**
 * A person's initials in a coloured circle, standing in for a photo until Beacon has them. Purely
 * decorative: the name is always shown next to it.
 */
export function Initials({name, id, size = 'M'}: InitialsProps) {
  const hue = id === undefined ? undefined : initialsHueFor(id);
  return (
    <span aria-hidden="true" data-hue={hue} className={circle({size, hue})}>
      {initialsOf(name)}
    </span>
  );
}
