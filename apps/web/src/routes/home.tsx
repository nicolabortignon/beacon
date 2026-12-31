import {ButtonGroup, Content, Heading, IllustratedMessage, LinkButton} from '@react-spectrum/s2';
import {PageLayout} from '../app/PageLayout';
import {Feed} from '../posts/Feed';

/** The home feed: posts from every group the reader is in, newest first. */
export function HomePage() {
  return (
    <PageLayout title="Home" isNarrow>
      <Feed
        source={{kind: 'home'}}
        label="Home feed"
        emptyState={
          <IllustratedMessage>
            <Heading>Your feed is empty</Heading>
            <Content>Posts from the groups you’re in appear here. Find a group to join.</Content>
            <ButtonGroup>
              <LinkButton href="/groups" variant="secondary">
                Find groups
              </LinkButton>
            </ButtonGroup>
          </IllustratedMessage>
        }
      />
    </PageLayout>
  );
}
