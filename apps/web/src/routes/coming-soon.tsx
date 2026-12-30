import {Content, Heading, IllustratedMessage} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};

const page = style({
  display: 'flex',
  flexGrow: 1,
  alignItems: 'center',
  justifyContent: 'center',
  padding: 32
});

interface ComingSoonProps {
  /** Page name for the document title. */
  title: string;
  heading: string;
  description: string;
}

/**
 * Empty state for a section that isn't built yet. No illustration: Adobe's illustrations are off
 * limits for Beacon until it has its own set.
 */
export function ComingSoon({title, heading, description}: ComingSoonProps) {
  return (
    <div className={page}>
      <title>{`${title} · Beacon`}</title>
      <IllustratedMessage>
        <Heading level={1}>{heading}</Heading>
        <Content>{description}</Content>
      </IllustratedMessage>
    </div>
  );
}
