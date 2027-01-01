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
import {useInfiniteQuery} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {errorMessage} from '../../../lib/errors';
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
  useEffect(() => {
    if (focusSignal > 0) composer.current?.focus();
  }, [focusSignal]);

  const items = commentsInOrder(comments.data);
  return (
    <section aria-label={`Comments on the post by ${post.author.displayName}`} className={section}>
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
            <div>
              <ActionButton
                isQuiet
                size="S"
                isDisabled={comments.isFetchingNextPage}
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
            <ul aria-label="Comments" className={list}>
              {items.map(comment => (
                <li key={comment.id}>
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
        <p className={note}>
          {'Only members of '}
          <Link href={groupHref(post.group.id)}>{post.group.name}</Link>
          {' can comment.'}
        </p>
      )}
    </section>
  );
}

/**
 * A top-level comment and its thread: "View N replies" opens the replies, and Reply (on the
 * comment or any reply) opens a composer at the end of the thread. Answering a reply mentions its
 * author, since every reply goes to the thread's comment.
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
          {comment.replyCount > 0 && !showReplies && (
            <ActionButton isQuiet size="S" onPress={() => setShowReplies(true)}>
              <Text>
                {comment.replyCount === 1 ? 'View 1 reply' : `View ${comment.replyCount} replies`}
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
  const items = repliesInOrder(replies.data);
  return (
    <>
      {items.length > 0 && (
        <ul aria-label={`Replies to ${parent.author.displayName}`} className={`${list} ${stretch}`}>
          {items.map(reply => (
            <li key={reply.id}>
              <CommentItem comment={reply} onReply={onReply} now={now} />
            </li>
          ))}
        </ul>
      )}
      {replies.hasNextPage && (
        <ActionButton
          isQuiet
          size="S"
          isDisabled={replies.isFetchingNextPage}
          onPress={() => void replies.fetchNextPage()}>
          <Text>View more replies</Text>
        </ActionButton>
      )}
    </>
  );
}
