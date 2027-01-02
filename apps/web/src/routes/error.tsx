import {Button, ButtonGroup, Content, IllustratedMessage} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useRouter} from '@tanstack/react-router';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';

const page = style({
  display: 'flex',
  flexGrow: 1,
  alignItems: 'center',
  justifyContent: 'center',
  padding: 32
});

/**
 * Shown instead of a page that fails to load or render; inside the app frame when the frame
 * itself still works. "Try again" reloads the route and resets the error.
 */
export function RouteError() {
  const router = useRouter();
  return (
    <div className={page}>
      <DocumentTitle page="Something went wrong" />
      <IllustratedMessage>
        <PageHeading>Something went wrong</PageHeading>
        <Content>This page couldn't be shown. Try again, or come back later if it keeps happening.</Content>
        <ButtonGroup>
          <Button variant="accent" onPress={() => router.invalidate()}>
            Try again
          </Button>
        </ButtonGroup>
      </IllustratedMessage>
    </div>
  );
}
