import {Button, ButtonGroup, Content, IllustratedMessage, LinkButton} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQuery} from '@tanstack/react-query';
import {useNavigate, useParams, useSearch} from '@tanstack/react-router';
import {useMemo} from 'react';
import {DocumentTitle} from '../app/DocumentTitle';
import {PageHeading} from '../app/PageHeading';
import {SIDE_COLUMN} from '../app/frame';
import {PageLayout} from '../app/PageLayout';
import {PostGroupAside} from '../groups/GroupAside';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {groupHref} from '../lib/links';
import {postQuery} from '../lib/posts';
import {isRemovedByModerator, RemovedPost} from '../moderation/RemovedPost';
import {useReportViewOnOpen} from '../posts/engagement/useViewReport';
import {PostCard} from '../posts/PostCard';
import {
  LoadingHeadingText,
  PostAsidePlaceholders,
  PostPagePlaceholders
} from '../ui/PageSkeletons';
import {useMediaQuery} from '../ui/useMediaQuery';

/**
 * A single post, as reached from its time link or a shared address. With `?comment=` (and
 * `&reply=`), that comment is shown in place and focused once it has loaded. From 1280px, what
 * its group is about sits beside it, with the way to the group; below that, "More from" the group
 * is under the post.
 */
export function PostPage() {
  const {id} = useParams({from: '/shell/posts/$id'});
  const {comment, reply} = useSearch({from: '/shell/posts/$id'});
  const commentTarget = useMemo(
    () => (comment ? {commentId: comment, replyId: reply} : undefined),
    [comment, reply]
  );
  const navigate = useNavigate();
  const post = useQuery(postQuery(id));
  const isSideColumn = useMediaQuery(SIDE_COLUMN, false);
  useReportViewOnOpen(post.data);

  if (post.isPending) {
    // As PostPageSkeleton, but in this PageLayout, with its side column (a placeholder until the
    // post says which group), so the heading (focused after navigating) stays the same element
    // when the post arrives.
    return (
      <PageLayout
        title="Post"
        heading={<LoadingHeadingText status="Loading post…" placeholder="Post by someone" />}
        aside={<PostAsidePlaceholders />}
        asideLabel={null}
        narrowAside="hide">
        <PostPagePlaceholders />
      </PageLayout>
    );
  }
  if (post.isError) {
    // A moderator's removal answers 410 to those who could read the post (Eltanin).
    if (isRemovedByModerator(post.error)) return <RemovedPost />;
    // Deleted posts and posts in groups the reader can't see both answer 404.
    const notFound = problemOf(post.error)?.status === 404;
    return (
      <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
        <DocumentTitle page={notFound ? 'Post not found' : 'Post unavailable'} />
        <IllustratedMessage>
          <PageHeading>
            {notFound ? 'This post isn’t available' : 'This post couldn’t be loaded'}
          </PageHeading>
          <Content>
            {notFound
              ? 'It may have been deleted, or it’s in a group you can’t see.'
              : errorMessage(post.error)}
          </Content>
          <ButtonGroup>
            {notFound ? (
              <LinkButton href="/" variant="secondary">
                Go to Home
              </LinkButton>
            ) : (
              <Button variant="secondary" onPress={() => void post.refetch()}>
                Try again
              </Button>
            )}
          </ButtonGroup>
        </IllustratedMessage>
      </div>
    );
  }

  const {author, group} = post.data;
  return (
    <PageLayout
      title={`Post by ${author.displayName}`}
      aside={<PostGroupAside group={group} />}
      asideLabel={`About ${group.name}`}
      narrowAside="hide">
      <PostCard
        post={post.data}
        showComments
        commentTarget={commentTarget}
        onDeleted={() => void navigate({href: groupHref(group.id), replace: true})}
      />
      {!isSideColumn && (
        <div>
          <LinkButton href={groupHref(group.id)} variant="secondary">
            {`More from ${group.name}`}
          </LinkButton>
        </div>
      )}
    </PageLayout>
  );
}
