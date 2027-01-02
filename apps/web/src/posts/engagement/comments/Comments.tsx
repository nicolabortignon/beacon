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
import {PAGE_HEADING_ID} from '../../../app/PageHeading';
import {errorMessage} from '../../../lib/errors';
import {groupQuery} from '../../../lib/groups';
import {groupHref} from '../../../lib/links';
import {useCurrentUser} from '../../../lib/session';
import {useLivePollInterval} from '../../../live';
import {useNow} from '../useNow';
import type {CommentEditorHandle} from './CommentEditor';
import {CommentItem} from './CommentItem';
import {commentAnchorId, commentAuthorId} from './anchors';
import {
  COMMENTS_POLL_MS,
  commentsInOrder,
  commentsQuery,
  repliesInOrder,
  repliesQuery
} from './commentsCache';
import {NewComment} from './NewComment';
import {RemovedComment} from './RemovedComment';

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

// The comment a link pointed to takes focus on arrival; keyboard users see where it is.
const anchored = style({
  borderRadius: 'default',
  outlineStyle: {default: 'none', ':focus-visible': 'solid'},
  outlineWidth: 2,
  outlineOffset: 4,
  outlineColor: 'focus-ring'
});

// Where the comment a link pointed to would be, when it can't be found; it takes focus instead.
const missingNote = style({
  margin: 0,
  font: 'body',
  color: 'gray-800',
  borderRadius: 'default',
  outlineStyle: {default: 'none', ':focus-visible': 'solid'},
  outlineWidth: 2,
  outlineOffset: 4,
  outlineColor: 'focus-ring'
});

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

/**
 * The comment a link points to (a notification, `?comment=` on the post's page): a top-level
 * comment, or with `replyId` a reply in its thread.
 */
export interface CommentTarget {
  commentId: string;
  replyId?: string;
}

/** How many more pages of comments, or of a thread, are loaded at most to find a link's comment. */
const PAGES_TO_FIND = 10;

/**
 * Loads more of `query` until `id` is among `items`, for the comment a link points to: at most
 * PAGES_TO_FIND more pages, one at a time, and none after a page fails. Returns whether it has
 * stopped looking without finding it.
 */
function useLoadUntilFound(
  query: {
    data?: {pages: unknown[]};
    hasNextPage: boolean;
    isFetchingNextPage: boolean;
    isFetchNextPageError: boolean;
    fetchNextPage: () => Promise<unknown>;
  },
  items: readonly Comment[],
  id: string | undefined
): boolean {
  const isFound = id === undefined || items.some(comment => comment.id === id);
  const pages = query.data?.pages.length ?? 0;
  const mayHaveIt = query.hasNextPage && pages <= PAGES_TO_FIND && !query.isFetchNextPageError;
  const canLoadMore = !isFound && pages > 0 && mayHaveIt && !query.isFetchingNextPage;
  const {fetchNextPage} = query;
  useEffect(() => {
    if (canLoadMore) void fetchNextPage();
  }, [canLoadMore, pages, fetchNextPage]);
  return !isFound && pages > 0 && !mayHaveIt && !query.isFetchingNextPage;
}

/** Said in place of the comment a link points to, when it can't be found. */
const MISSING_COMMENT = 'That comment was deleted or is further back in the conversation.';

/** Whether focus is where arriving on the page left it: nowhere, or on the page's heading. */
function isFocusWhereArrivalLeftIt(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || active.id === PAGE_HEADING_ID;
}

/**
 * A ref for the element of the comment a link points to (or the note saying it can't be found):
 * the first time it's on the page, it's scrolled into view and takes focus, after the page's
 * heading has taken it on arrival. Only if focus is still where arriving left it, so a reader who
 * has moved on isn't pulled back; and only once, so refreshes leave focus alone.
 */
function useRevealOnce() {
  const revealed = useRef(false);
  return useCallback((element: HTMLElement | null) => {
    if (!element || revealed.current) return;
    revealed.current = true;
    requestAnimationFrame(() => {
      if (!element.isConnected || !isFocusWhereArrivalLeftIt()) return;
      element.scrollIntoView?.({block: 'center'});
      element.focus({preventScroll: true});
    });
  }, []);
}

export interface CommentsProps {
  post: Post;
  /** Changes when the reader asks to write a comment: the composer takes focus. */
  focusSignal?: number;
  /** The comment a link points to, shown and focused once it has loaded. */
  target?: CommentTarget;
}

/**
 * A post's comments, under it: the latest page, oldest first, with "View earlier comments" above;
 * each with its replies one level down; then the composer. People who can't comment are told who
 * can.
 */
export function Comments({post, focusSignal = 0, target}: CommentsProps) {
  // While the realtime stream is live, new comments are loaded as they're written.
  const refetchInterval = useLivePollInterval(COMMENTS_POLL_MS);
  const comments = useInfiniteQuery({...commentsQuery(post.id), refetchInterval});
  const now = useNow();
  const composer = useRef<CommentEditorHandle>(null);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (focusSignal > 0) composer.current?.focus();
  }, [focusSignal]);
  const items = commentsInOrder(comments.data);
  // Once there are none left, the button goes; focus goes to the earliest comment.
  const earlierRef = useFocusWhenGone(() => listRef.current?.querySelector('li'));
  const isMissing = useLoadUntilFound(comments, items, target?.commentId);
  const reveal = useRevealOnce();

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
              {items.map(comment => {
                const isTarget = comment.id === target?.commentId;
                // The element focused is the reply, when the link is to one.
                const isAnchor = isTarget && target?.replyId === undefined;
                return (
                  <li
                    key={comment.id}
                    id={commentAnchorId(comment.id)}
                    data-comment-id={comment.id}
                    ref={isAnchor ? reveal : undefined}
                    tabIndex={isAnchor ? -1 : undefined}
                    aria-labelledby={isAnchor ? commentAuthorId(comment.id) : undefined}
                    className={isAnchor ? anchored : undefined}>
                    <CommentThread
                      comment={comment}
                      post={post}
                      now={now}
                      replyTarget={isTarget ? target?.replyId : undefined}
                    />
                  </li>
                );
              })}
            </ul>
          )}
          {isMissing && (
            <p ref={reveal} tabIndex={-1} className={missingNote}>
              {MISSING_COMMENT}
            </p>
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
function CommentThread({
  comment,
  post,
  now,
  replyTarget
}: {
  comment: Comment;
  post: Post;
  now: number;
  /** A reply in this thread that a link points to: the thread opens to show it. */
  replyTarget?: string;
}) {
  const me = useCurrentUser();
  const [showReplies, setShowReplies] = useState(replyTarget !== undefined);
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
      <CommentOrTombstone comment={comment} onReply={reply} now={now} />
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
          {showReplies && (
            <Replies parent={comment} onReply={reply} now={now} target={replyTarget} />
          )}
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

/**
 * A comment or reply, or in its place the tombstone of one a moderator removed (Eltanin), which
 * offers nothing to do; its replies stay under it.
 */
function CommentOrTombstone({
  comment,
  onReply,
  now
}: {
  comment: Comment;
  onReply: (comment: Comment) => void;
  now: number;
}) {
  if (comment.removedByModerator) return <RemovedComment comment={comment} now={now} />;
  return <CommentItem comment={comment} onReply={onReply} now={now} />;
}

function Replies({
  parent,
  onReply,
  now,
  target
}: {
  parent: Comment;
  onReply: (comment: Comment) => void;
  now: number;
  /** The reply a link points to. */
  target?: string;
}) {
  const refetchInterval = useLivePollInterval(COMMENTS_POLL_MS);
  const replies = useInfiniteQuery({...repliesQuery(parent.id), refetchInterval});
  const listRef = useRef<HTMLUListElement>(null);
  const items = repliesInOrder(replies.data);
  const isMissing = useLoadUntilFound(replies, items, target);
  const reveal = useRevealOnce();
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
          {items.map(reply => {
            const isTarget = reply.id === target;
            return (
              <li
                key={reply.id}
                id={commentAnchorId(reply.id)}
                data-comment-id={reply.id}
                ref={isTarget ? reveal : undefined}
                tabIndex={isTarget ? -1 : undefined}
                aria-labelledby={isTarget ? commentAuthorId(reply.id) : undefined}
                className={isTarget ? anchored : undefined}>
                <CommentOrTombstone comment={reply} onReply={onReply} now={now} />
              </li>
            );
          })}
        </ul>
      )}
      {isMissing && (
        <p ref={reveal} tabIndex={-1} className={missingNote}>
          {MISSING_COMMENT}
        </p>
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
