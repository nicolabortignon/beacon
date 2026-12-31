import {Content, Heading, IllustratedMessage} from '@react-spectrum/s2';
import {useParams} from '@tanstack/react-router';
import {PageLayout} from '../app/PageLayout';
import {Feed} from '../posts/Feed';

/** A hashtag's feed: the posts the reader can see that use it, newest first. */
export function HashtagPage() {
  const {tag} = useParams({from: '/shell/hashtags/$tag'});
  return (
    <PageLayout
      title={`#${tag}`}
      description="Posts with this hashtag that you can see, newest first."
      isNarrow>
      <Feed
        // A new hashtag is a new feed: nothing carries over from the previous one.
        key={tag}
        source={{kind: 'hashtag', tag}}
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
