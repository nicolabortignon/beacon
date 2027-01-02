import {type Comment, parseBeaconMarkdown, type ReactionSummary} from '@beacon/core';
import {
  ActionButton,
  ActionMenu,
  AlertDialog,
  DialogContainer,
  Link,
  MenuItem,
  Text
} from '@react-spectrum/s2';
import DeleteIcon from '@react-spectrum/s2/icons/Delete';
import EditIcon from '@react-spectrum/s2/icons/Edit';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useCallback, useMemo, useRef, useState} from 'react';
import {engagementApi} from '../../../lib/engagementApi';
import {errorMessage} from '../../../lib/errors';
import {formatDateTime, formatRelativeTime, formatWait} from '../../../lib/format';
import {problemOf} from '../../../lib/http';
import {personHref} from '../../../lib/links';
import {toast, tryAgain} from '../../../lib/toast';
import {useReportMenu} from '../../../moderation/useReportMenu';
import {PersonAvatar} from '../../../ui/PersonAvatar';
import {BeaconMarkdown} from '../../BeaconMarkdown';
import {ReactionControls} from '../ReactionControls';
import {ReactionSummaryButton} from '../ReactionSummary';
import {metadataText} from '../styles';
import {writeOverFetches} from '../cacheWrites';
import {localChangeKeys, trackLocalChange} from '../localChanges';
import {
  commentFilters,
  commentMutationKeys,
  commentRemoved,
  isPendingComment,
  listFilter,
  patchComment,
  removeComment
} from './commentsCache';
import {commentAuthorId} from './anchors';
import {focusAfterRemoving} from './focusAfterRemoving';
import {LazyCommentEditor} from './LazyCommentEditor';

const row = style({display: 'flex', alignItems: 'start', gap: 8});

const main = style({display: 'flex', flexDirection: 'column', gap: 4, flexGrow: 1, minWidth: 0});

const bubble = style<{isPending: boolean}>({
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  paddingX: 12,
  paddingY: 8,
  borderRadius: 'lg',
  // gray-50, not gray-100: the author's name and mentions are S2 links (accent-900), which need
  // 4.5:1 and get 4.53 (light) and 4.90 (dark) here, against 3.96 and 3.98 on gray-100.
  backgroundColor: 'gray-50',
  opacity: {default: 1, isPending: 0.7}
});

const header = style({display: 'flex', alignItems: 'center', gap: 8});

const name = style({font: 'ui', fontWeight: 'bold', margin: 0, flexGrow: 1, minWidth: 0});

const actions = style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4});

/** How long ago, in Geist Mono, with the full date and time for pointer users. */
function CommentTime({iso, now}: {iso: string; now: number}) {
  return (
    <time dateTime={iso} title={formatDateTime(iso)} className={metadataText}>
      {formatRelativeTime(iso, now)}
    </time>
  );
}

function editRefusal(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.code === 'rate_limited') {
    return `You’re editing quickly. Try again ${formatWait(problem.retryAfterSeconds)}.`;
  }
  const body = problem?.fieldErrors.body;
  if (problem?.code === 'validation_failed' && body) return body;
  return errorMessage(error, {
    group_archived: 'The group has been archived, so its comments can’t change.',
    forbidden: 'You can’t edit this comment.',
    not_found: 'This comment has been deleted.'
  });
}

export interface CommentItemProps {
  comment: Comment;
  /** Called by Reply, offered when the server allows it. */
  onReply?: (comment: Comment) => void;
  now: number;
}

/**
 * A comment or reply: who wrote it and when, its text, and what the server lets the reader do
 * with it (`comment.viewer`): react, reply, and edit or delete from its menu, where others'
 * comments can be reported too.
 */
export function CommentItem({comment, onReply, now}: CommentItemProps) {
  const queryClient = useQueryClient();
  const {author, viewer} = comment;
  const pending = isPendingComment(comment);
  const blocks = useMemo(() => parseBeaconMarkdown(comment.body), [comment.body]);
  const [isEditing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const menuButton = useRef<{focus(): void} | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const isReply = comment.parentId !== null;
  const noun = isReply ? 'reply' : 'comment';
  const reportMenu = useReportMenu({
    target: {kind: 'comment', id: comment.id},
    authorId: author.id,
    contentLabel: noun
  });

  const {id, postId, parentId} = comment;
  const writeReactions = useCallback(
    (reactions: ReactionSummary) =>
      void writeOverFetches(queryClient, [listFilter({postId, parentId})], () =>
        patchComment(queryClient, {id, postId, parentId}, current => ({...current, reactions}))
      ),
    [queryClient, id, postId, parentId]
  );

  const stopEditing = () => {
    setEditing(false);
    setEditError(null);
    requestAnimationFrame(() => menuButton.current?.focus());
  };

  const save = useMutation({
    mutationFn: (body: string) => engagementApi.editComment(comment.id, {body}),
    onSuccess: async updated => {
      await writeOverFetches(queryClient, [listFilter(comment)], () =>
        patchComment(queryClient, comment, () => updated)
      );
      toast('positive', isReply ? 'Reply updated.' : 'Comment updated.');
      stopEditing();
    },
    onError: error => setEditError(`Your changes weren’t saved. ${editRefusal(error)}`)
  });

  const remove = useMutation({
    // Named, so the realtime stream leaves this comment to the deletion (see live/routing.ts).
    mutationKey: commentMutationKeys.delete(comment.id),
    mutationFn: () => engagementApi.deleteComment(comment.id),
    onSuccess: () => takeAway('positive', isReply ? 'Reply deleted.' : 'Comment deleted.'),
    onError: error => {
      // Deleted already, by someone else or with its thread: it goes here too.
      if (problemOf(error)?.code === 'not_found') {
        return takeAway('info', `The ${noun} had been deleted already.`);
      }
      toast(
        'negative',
        `The ${noun} wasn’t deleted. ${errorMessage(error)}`,
        tryAgain(error, () => remove.mutate())
      );
    }
  });

  /** Takes the comment away here, moving focus to the one that takes its place, and says so. */
  async function takeAway(variant: 'positive' | 'info', message: string) {
    const next = focusAfterRemoving(rootRef.current);
    await writeOverFetches(queryClient, commentFilters(comment), () => {
      removeComment(queryClient, comment);
      commentRemoved(queryClient, comment);
    });
    toast(variant, message);
    requestAnimationFrame(() => next?.focus());
  }

  const hasMenu =
    !pending && !isEditing && (viewer.canEdit || viewer.canDelete || reportMenu.items.length > 0);
  return (
    <div ref={rootRef} className={row}>
      <PersonAvatar name={author.displayName} id={author.id} photo={author.photo} />
      <div className={main}>
        <div className={bubble({isPending: pending})}>
          <div className={header}>
            <p id={commentAuthorId(comment.id)} className={name}>
              <Link href={personHref(author.id)} isStandalone isQuiet>
                {author.displayName}
              </Link>
            </p>
            {hasMenu && (
              <ActionMenu
                ref={menuButton as never}
                isQuiet
                aria-label={`Actions for the ${noun} by ${author.displayName}`}
                onAction={key => {
                  if (reportMenu.onAction(key)) return;
                  if (key === 'edit') setEditing(true);
                  else if (key === 'delete') setConfirmingDelete(true);
                }}>
                {[
                  viewer.canEdit && (
                    <MenuItem key="edit" id="edit" textValue="Edit">
                      <EditIcon />
                      <Text slot="label">Edit</Text>
                    </MenuItem>
                  ),
                  viewer.canDelete && (
                    <MenuItem key="delete" id="delete" textValue="Delete">
                      <DeleteIcon />
                      <Text slot="label">Delete…</Text>
                    </MenuItem>
                  ),
                  ...reportMenu.items
                ].filter(Boolean)}
              </ActionMenu>
            )}
          </div>
          {isEditing ? (
            <LazyCommentEditor
              label={isReply ? 'Edit reply' : 'Edit comment'}
              placeholder={isReply ? 'Write a reply…' : 'Write a comment…'}
              submitLabel="Save"
              initialBody={comment.body}
              autoFocus
              isPending={save.isPending}
              error={editError}
              onCancel={stopEditing}
              onSubmit={body => {
                if (body === comment.body) stopEditing();
                else save.mutate(body);
              }}
            />
          ) : (
            <BeaconMarkdown blocks={blocks} />
          )}
        </div>
        <div className={actions}>
          {pending ? (
            <span className={metadataText}>Posting…</span>
          ) : (
            <CommentTime iso={comment.createdAt} now={now} />
          )}
          {comment.editedAt && (
            <>
              <span aria-hidden="true" className={metadataText}>
                ·
              </span>
              <span className={metadataText}>Edited</span>
            </>
          )}
          {!pending && viewer.canReact && (
            <ReactionControls
              target={{kind: 'comment', id: comment.id}}
              summary={comment.reactions}
              write={writeReactions}
              subject={`the ${noun} by ${author.displayName}`}
            />
          )}
          {!pending && viewer.canReply && onReply && (
            <ActionButton
              isQuiet
              aria-label={`Reply to ${author.displayName}`}
              onPress={() => onReply(comment)}>
              <Text>Reply</Text>
            </ActionButton>
          )}
          <ReactionSummaryButton
            size="S"
            target={{kind: 'comment', id: comment.id}}
            summary={comment.reactions}
          />
        </div>
      </div>
      <DialogContainer onDismiss={() => setConfirmingDelete(false)}>
        {confirmingDelete && (
          <AlertDialog
            title={`Delete this ${noun}?`}
            variant="destructive"
            primaryActionLabel="Delete"
            cancelLabel="Cancel"
            onPrimaryAction={() =>
              // The post's comments count as changing here until it's done (localChanges.ts).
              trackLocalChange(
                queryClient,
                localChangeKeys.comments(comment.postId),
                remove.mutateAsync()
              )
            }>
            {!isReply && comment.replyCount > 0
              ? 'Its replies will be deleted too. You can’t undo this.'
              : 'You can’t undo this.'}
          </AlertDialog>
        )}
      </DialogContainer>
      {reportMenu.dialog}
    </div>
  );
}
