import type {Comment, Post} from '@beacon/core';
import {
  ActionButton,
  Button,
  Content,
  Heading,
  InlineAlert,
  Link,
  ProgressCircle,
  Text
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery, useQuery} from '@tanstack/react-query';
import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {errorMessage} from '../../../lib/errors';
import {groupQuery} from '../../../lib/groups';
import {groupHref} from '../../../lib/links';
import {useCurrentUser} from '../../../lib/session';
import {useNow} from '../useNow';
import type {CommentEditorHandle} from './CommentEditor';
import {CommentItem} from './CommentItem';
import {commentsInOrder, commentsQuery, repliesInOrder, repliesQuery} from './commentsCache';
import {NewComment} from './NewComment';

const section = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  paddingTop: 12,
  borderTopWidth: 1,
  borderBottomWidth: 0,
  borderStartWidth: 0,
  borderEndWidth: 0,
  borderStyle: 'solid',
  borderColor: 'gray-200'
});

const list = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});

// Replies sit under their comment, past its avatar.
const thread = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'start',
  gap: 8,
  paddingStart: 40,
  marginTop: 8
});

const stretch = style({alignSelf: 'stretch'});

const note = style({margin: 0, font: 'body', color: 'gray-800'});

const loading = style({display: 'flex', justifyContent: 'center'});

/**
 * A ref for the wrapper of a button that goes once it has shown everything ("View earlier
 * comments"): if focus is on it as it goes, the first link or button of `target()` takes it.
 * However the last page comes, even loaded again after a change written meanwhile.
 */
function useFocusWhenGone(target: () => Element | null | undefined) {
  const latest = useRef(target);
  useLayoutEffect(() => {
    latest.current = target;
  });
  return useCallback((wrapper: HTMLElement | null) => {
    if (!wrapper) return;
    // React calls this while the wrapper is still in the page, before taking it out.
    return () => {
      if (!wrapper.contains(document.activeElement)) return;
      requestAnimationFrame(() => {
        latest.current()?.querySelector<HTMLElement>('a[href], button:not([disabled])')?.focus();
      });
    };
  }, []);
}

export interface CommentsProps {
  post: Post;
  /** Changes when the reader asks to write a comment: the composer takes focus. */
  focusSignal?: number;
}

/**
 * A post's comments, under it: the latest page, oldest first, with "View earlier comments" above;
 * each with its replies one level down; then the composer. People who can't comment are told who
 * can.
 */
export function Comments({post, focusSignal = 0}: CommentsProps) {
  const comments = useInfiniteQuery(commentsQuery(post.id));
  const now = useNow();
  const composer = useRef<CommentEditorHandle>(null);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (focusSignal > 0) composer.current?.focus();
  }, [focusSignal]);
  const items = commentsInOrder(comments.data);
  // Once there are none left, the button goes; focus goes to the earliest comment.
  const earlierRef = useFocusWhenGone(() => listRef.current?.querySelector('li'));

  return (
    <section
      aria-label={`Comments on the post by ${post.author.displayName}`}
      // Where focus goes when there's nothing nearer to go to, e.g. the last comment is deleted.
      tabIndex={-1}
      className={section}>
      {comments.isPending ? (
        <div className={loading}>
          <ProgressCircle size="S" isIndeterminate aria-label="Loading comments" />
        </div>
      ) : comments.isError && !comments.data ? (
        <InlineAlert variant="negative">
          <Heading>Comments couldn’t be loaded</Heading>
          <Content>
            {errorMessage(comments.error)}{' '}
            <Button variant="secondary" onPress={() => void comments.refetch()}>
              Try again
            </Button>
          </Content>
        </InlineAlert>
      ) : (
        <>
          {comments.hasNextPage && (
            <div ref={earlierRef}>
              <ActionButton
                isQuiet
                isPending={comments.isFetchingNextPage}
                onPress={() => void comments.fetchNextPage()}>
                <Text>View earlier comments</Text>
              </ActionButton>
            </div>
          )}
          {comments.isFetchNextPageError && (
            <InlineAlert variant="negative">
              <Content>{`Earlier comments couldn’t be loaded. ${errorMessage(comments.error)}`}</Content>
            </InlineAlert>
          )}
          {items.length > 0 && (
            <ul ref={listRef} aria-label="Comments" className={list}>
              {items.map(comment => (
                <li key={comment.id} data-comment-id={comment.id}>
                  <CommentThread comment={comment} post={post} now={now} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {post.viewer.canComment ? (
        <NewComment
          postId={post.id}
          parentId={null}
          autoFocus={focusSignal > 0}
          handleRef={composer}
        />
      ) : (
        <CommentsClosed post={post} />
      )}
    </section>
  );
}

/**
 * Why the reader can't comment, in place of the composer. The server says no for two reasons:
 * they aren't a member, or the group is archived; the group says which. Nothing shows until it
 * has loaded.
 */
function CommentsClosed({post}: {post: Post}) {
  const group = useQuery(groupQuery(post.group.id));
  if (group.isPending) return null;
  if (group.isError) return <p className={note}>You can’t comment on this post.</p>;
  if (group.data.archivedAt !== null) {
    return <p className={note}>This group is archived, so nobody can comment.</p>;
  }
  return (
    <p className={note}>
      {'Only members of '}
      <Link href={groupHref(post.group.id)}>{post.group.name}</Link>
      {' can comment.'}
    </p>
  );
}

/**
 * A top-level comment and its thread: "View N replies" shows the replies (and "Hide replies" hides
 * them), and Reply (on the comment or any reply) opens a composer at the end of the thread.
 * Answering a reply mentions its author, since every reply goes to the thread's comment.
 */
function CommentThread({comment, post, now}: {comment: Comment; post: Post; now: number}) {
  const me = useCurrentUser();
  const [showReplies, setShowReplies] = useState(false);
  const [replying, setReplying] = useState<{
    key: number;
    mention: {name: string; userId: string} | null;
  } | null>(null);
  const composer = useRef<CommentEditorHandle>(null);

  function reply(to: Comment) {
    setShowReplies(true);
    const mention =
      to.parentId !== null && to.author.id !== me?.id
        ? {name: to.author.displayName, userId: to.author.id}
        : null;
    if (replying && composer.current) {
      if (mention) composer.current.addMention(mention.name, mention.userId);
      else composer.current.focus();
      return;
    }
    setReplying(previous => ({key: (previous?.key ?? 0) + 1, mention}));
  }

  const hasThread = comment.replyCount > 0 || replying !== null;
  return (
    <>
      <CommentItem comment={comment} onReply={reply} now={now} />
      {hasThread && (
        <div className={thread}>
          {comment.replyCount > 0 && (
            <ActionButton
              isQuiet
              aria-expanded={showReplies}
              onPress={() => setShowReplies(shown => !shown)}>
              <Text>
                {showReplies
                  ? 'Hide replies'
                  : comment.replyCount === 1
                    ? 'View 1 reply'
                    : `View ${comment.replyCount} replies`}
              </Text>
            </ActionButton>
          )}
          {showReplies && <Replies parent={comment} onReply={reply} now={now} />}
          {replying && (
            <div className={stretch}>
              <NewComment
                key={replying.key}
                postId={post.id}
                parentId={comment.id}
                initialMention={replying.mention}
                autoFocus
                handleRef={composer}
              />
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Replies({
  parent,
  onReply,
  now
}: {
  parent: Comment;
  onReply: (comment: Comment) => void;
  now: number;
}) {
  const replies = useInfiniteQuery(repliesQuery(parent.id));
  const listRef = useRef<HTMLUListElement>(null);
  const items = repliesInOrder(replies.data);
  // How many replies showed when more were asked for: once there are none left, the button goes,
  // and focus goes to the first reply it brought.
  const shownBefore = useRef(0);
  const moreRef = useFocusWhenGone(
    () => listRef.current?.children[shownBefore.current] ?? listRef.current?.lastElementChild
  );
  if (replies.isPending) {
    return <ProgressCircle size="S" isIndeterminate aria-label="Loading replies" />;
  }
  if (replies.isError && !replies.data) {
    return (
      <InlineAlert variant="negative">
        <Heading>Replies couldn’t be loaded</Heading>
        <Content>
          {errorMessage(replies.error)}{' '}
          <Button variant="secondary" onPress={() => void replies.refetch()}>
            Try again
          </Button>
        </Content>
      </InlineAlert>
    );
  }
  return (
    <>
      {items.length > 0 && (
        <ul
          ref={listRef}
          aria-label={`Replies to ${parent.author.displayName}`}
          className={`${list} ${stretch}`}>
          {items.map(reply => (
            <li key={reply.id} data-comment-id={reply.id}>
              <CommentItem comment={reply} onReply={onReply} now={now} />
            </li>
          ))}
        </ul>
      )}
      {replies.hasNextPage && (
        <div ref={moreRef}>
          <ActionButton
            isQuiet
            isPending={replies.isFetchingNextPage}
            onPress={() => {
              shownBefore.current = items.length;
              void replies.fetchNextPage();
            }}>
            <Text>View more replies</Text>
          </ActionButton>
        </div>
      )}
    </>
  );
}
