import {style} from '@react-spectrum/s2/style' with {type: 'macro'};

const circle = style<{size: 'M' | 'L'}>({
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
  backgroundColor: 'gray-200',
  color: 'gray-800',
  font: {
    size: {
      M: 'ui',
      L: 'title-xl'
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

/**
 * A person's initials in a grey circle, standing in for a photo until Beacon has them. Purely
 * decorative: the name is always shown next to it.
 */
export function Initials({name, size = 'M'}: {name: string; size?: 'M' | 'L'}) {
  return (
    <span aria-hidden="true" className={circle({size})}>
      {initialsOf(name)}
    </span>
  );
}
