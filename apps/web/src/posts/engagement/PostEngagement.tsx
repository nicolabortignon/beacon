import {type Post, postFaces, type ReactionSummary} from '@beacon/core';
import {ActionButton, Text} from '@react-spectrum/s2';
import CommentIcon from '@react-spectrum/s2/icons/Comment';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQueryClient} from '@tanstack/react-query';
import {useCallback, useId, useState} from 'react';
import {plural} from '../../lib/format';
import {MetaButton} from '../../ui/MetaButton';
import {type CommentTarget, Comments} from './comments/Comments';
import {PollView} from './poll/PollView';
import {writeOverFetches} from './cacheWrites';
import {patchCachedPost, postFilters} from './postCache';
import {ReactionControls} from './ReactionControls';
import {ReactionSummaryButton} from './ReactionSummary';
import {SeenBy} from './SeenBy';
import {metadataText} from './styles';

const footer = style({display: 'flex', flexDirection: 'column', gap: 4});

const summaryRow = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  minHeight: 24
});

const counts = style({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  marginStart: 'auto'
});

const actionRow = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  paddingTop: 4,
  borderTopWidth: 1,
  borderBottomWidth: 0,
  borderStartWidth: 0,
  borderEndWidth: 0,
  borderStyle: 'solid',
  borderColor: 'gray-200'
});

export interface PostEngagementProps {
  post: Post;
  /** Show the comments from the start: the post's own page. */
  showComments?: boolean;
  /** A comment a link points to, shown in place and focused. */
  commentTarget?: CommentTarget;
  /** The element holding the post's body, which is a poll's question. */
  questionId?: string;
}

/**
 * Everything under a post's body: its poll; the reactions, "N comments" and "Seen by N", with the
 * faces of the last people to react and (for those who may see who) to see it; the reader's
 * reaction and Comment, as `post.viewer` allows; and the comments, once opened.
 */
export function PostEngagement({
  post,
  showComments = false,
  commentTarget,
  questionId
}: PostEngagementProps) {
  const queryClient = useQueryClient();
  const [commentsOpen, setCommentsOpen] = useState(showComments);
  // Each press of Comment asks the composer to take focus.
  const [focusSignal, setFocusSignal] = useState(0);
  const commentsId = useId();
  const postId = post.id;
  // The server's answers bring the post's faces (`recent`); a change shown before its answer
  // keeps the ones shown until then.
  const writeReactions = useCallback(
    (reactions: ReactionSummary) =>
      void writeOverFetches(queryClient, postFilters(postId), () =>
        patchCachedPost(queryClient, postId, current => ({
          ...current,
          reactions: {...current.reactions, ...reactions}
        }))
      ),
    [queryClient, postId]
  );

  const {viewer, reactions, commentCount, seenCount, author} = post;
  const hasCounts = reactions.total > 0 || commentCount > 0 || seenCount > 0;
  const hasActions = viewer.canReact || viewer.canComment;
  const faces = postFaces(post);
  return (
    <>
      {post.poll && <PollView post={post} poll={post.poll} questionId={questionId} />}
      {(hasCounts || hasActions) && (
        <div className={footer}>
          {hasCounts && (
            <div className={summaryRow}>
              <ReactionSummaryButton
                target={{kind: 'post', id: post.id}}
                summary={reactions}
                people={faces.reactors}
              />
              <span className={counts}>
                {commentCount > 0 && (
                  <MetaButton
                    aria-expanded={commentsOpen}
                    aria-controls={commentsId}
                    onPress={() => {
                      setCommentsOpen(open => !open);
                      // Opened this way, focus stays here; only Comment sends it to the composer.
                      setFocusSignal(0);
                    }}>
                    {plural(commentCount, 'comment', 'comments')}
                  </MetaButton>
                )}
                {commentCount > 0 && seenCount > 0 && (
                  <span aria-hidden="true" className={metadataText}>
                    ·
                  </span>
                )}
                <SeenBy
                  postId={post.id}
                  count={seenCount}
                  canSeeList={viewer.canSeeSeenBy}
                  people={faces.seenBy}
                />
              </span>
            </div>
          )}
          {hasActions && (
            <div className={actionRow}>
              {viewer.canReact && (
                <ReactionControls
                  target={{kind: 'post', id: post.id}}
                  summary={reactions}
                  write={writeReactions}
                  subject={`the post by ${author.displayName}`}
                />
              )}
              {viewer.canComment && (
                <ActionButton
                  isQuiet
                  aria-label={`Comment on the post by ${author.displayName}`}
                  onPress={() => {
                    setCommentsOpen(true);
                    setFocusSignal(signal => signal + 1);
                  }}>
                  <CommentIcon />
                  <Text>Comment</Text>
                </ActionButton>
              )}
            </div>
          )}
        </div>
      )}
      <div id={commentsId}>
        {commentsOpen && <Comments post={post} focusSignal={focusSignal} target={commentTarget} />}
      </div>
    </>
  );
}
