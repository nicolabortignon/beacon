import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useHealth} from '../lib/useHealth';

// Metadata: Geist Mono at a fixed 12px, which doesn't grow with S2's touch scale.
const footer = style({
  fontFamily: '--beacon-font-mono',
  fontSize: '[12px]',
  lineHeight: '[16px]',
  color: 'gray-700',
  paddingX: 16,
  paddingY: 12
});

/** Shows `Beacon <version> · <commit>` for the running server, and nothing until it answers. */
export function VersionFooter() {
  const {data} = useHealth();
  if (!data) return null;
  return (
    <footer className={footer}>
      {`${data.name} ${data.version} · ${data.commit.slice(0, 7)}`}
    </footer>
  );
}
