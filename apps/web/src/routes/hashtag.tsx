import {Content, Heading, IllustratedMessage} from '@react-spectrum/s2';
import {useInfiniteQuery} from '@tanstack/react-query';
import {useParams} from '@tanstack/react-router';
import {PageLayout} from '../app/PageLayout';
import {feedQuery} from '../lib/posts';
import {Feed} from '../posts/Feed';

/**
 * A hashtag's feed: the posts the reader can see that use it, newest first. The address holds
 * the normalised tag (the route sees to it); the title shows the tag as the server has it. One
 * reading column, centred, with nothing beside it, as on Home.
 */
export function HashtagPage() {
  const {tag: addressTag} = useParams({from: '/shell/hashtags/$tag'});
  const {data: serverTag} = useInfiniteQuery({
    ...feedQuery({kind: 'hashtag', tag: addressTag}),
    select: data => data.pages[0]?.tag
  });
  const tag = serverTag ?? addressTag;
  return (
    <PageLayout
      title={`#${tag}`}
      description="Posts with this hashtag that you can see, newest first."
      width="reading">
      <Feed
        // A new hashtag is a new feed: nothing carries over from the previous one.
        key={addressTag}
        source={{kind: 'hashtag', tag: addressTag}}
        label={`Posts with #${tag}`}
        emptyState={
          <IllustratedMessage>
            <Heading>{`No posts with #${tag} yet`}</Heading>
            <Content>Posts that use this hashtag will appear here.</Content>
          </IllustratedMessage>
        }
      />
    </PageLayout>
  );
}
