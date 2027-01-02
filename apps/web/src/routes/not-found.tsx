import {ButtonGroup, Content, IllustratedMessage, LinkButton} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';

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
      <DocumentTitle page="Page not found" />
      <IllustratedMessage>
        <PageHeading>Page not found</PageHeading>
        <Content>This page doesn’t exist or has moved. Check the address, or start again from Home.</Content>
        <ButtonGroup>
          <LinkButton href="/" variant="secondary">
            Go to Home
          </LinkButton>
        </ButtonGroup>
      </IllustratedMessage>
    </div>
  );
}
