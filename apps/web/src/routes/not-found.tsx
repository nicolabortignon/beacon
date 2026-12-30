import {ButtonGroup, Content, Heading, IllustratedMessage, LinkButton} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};

const page = style({
  display: 'flex',
  flexGrow: 1,
  alignItems: 'center',
  justifyContent: 'center',
  padding: 32
});

export function NotFoundPage() {
  return (
    <div className={page}>
      <title>Page not found · Beacon</title>
      <IllustratedMessage>
        <Heading level={1}>Page not found</Heading>
        <Content>This page doesn't exist or has moved. Check the address, or start again from Home.</Content>
        <ButtonGroup>
          <LinkButton href="/" variant="secondary">
            Go to Home
          </LinkButton>
        </ButtonGroup>
      </IllustratedMessage>
    </div>
  );
}
