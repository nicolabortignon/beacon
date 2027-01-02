import {type GroupRef, parseBeaconMarkdown, type Post, type UserSummary} from '@beacon/core';
import {
  ActionMenu,
  AlertDialog,
  DialogContainer,
  Link,
  MenuItem,
  MenuSection,
  Text
} from '@react-spectrum/s2';
import BookmarkSingleFilledIcon from '@react-spectrum/s2/icons/BookmarkSingleFilled';
import DeleteIcon from '@react-spectrum/s2/icons/Delete';
import EditIcon from '@react-spectrum/s2/icons/Edit';
import PinOffIcon from '@react-spectrum/s2/icons/PinOff';
import PinOnIcon from '@react-spectrum/s2/icons/PinOn';
import VolumeOffIcon from '@react-spectrum/s2/icons/VolumeOff';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {memo, type Ref, useId, useMemo, useRef, useState} from 'react';
import {VisuallyHidden} from 'react-aria-components';
import {useAnnouncementMenu} from '../announcements/useAnnouncementMenu';
import {PostEditor} from '../composer';
import {errorMessage} from '../lib/errors';
import {groupHref, personHref, postHref} from '../lib/links';
import {forgetPost, postsApi, storePost} from '../lib/posts';
import {toast, tryAgain} from '../lib/toast';
import {useReportMenu} from '../moderation/useReportMenu';
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {PersonAvatar} from '../ui/PersonAvatar';
import {BeaconMarkdown} from './BeaconMarkdown';
import type {CommentTarget} from './engagement/comments/Comments';
import {PostEngagement} from './engagement/PostEngagement';
import {usePollMenu} from './engagement/poll/usePollMenu';
import {useViewReport} from './engagement/useViewReport';
import {PostMedia} from './media/PostMedia';
import {usePostImages} from './media/usePostImages';
import {metadata, RelativeTime} from './RelativeTime';
import {usePostSettingsMenu} from './usePostSettingsMenu';

export const card = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 16,
  borderRadius: 'lg',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  // Its colour, held where S2 looks for what things sit on, as S2's Card and Popover hold theirs:
  // the rings of the faces under a post (S2's avatar groups) are drawn in it, which would
  // otherwise be the Provider's background, not the card's.
  '--s2-container-bg': {
    type: 'backgroundColor',
    value: {default: 'layer-2', forcedColors: 'Background'}
  },
  backgroundColor: '--s2-container-bg'
});

// The post is the article, which a feed moves focus to (Page Down, Page Up), so Spectrum's focus
// ring goes on it; without one the browser drew its own black outline.
const article = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  borderRadius: 'lg',
  outlineStyle: {default: 'none', ':focus-visible': 'solid'},
  outlineWidth: 2,
  outlineOffset: 2,
  outlineColor: 'focus-ring'
});

export const header = style({display: 'flex', alignItems: 'start', gap: 12});

export const byline = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  flexGrow: 1,
  minWidth: 0
});

const names = style({font: 'ui', color: 'gray-700', margin: 0});

export const metaRow = style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4});

const pinnedLabel = style({display: 'inline-flex', alignItems: 'center', gap: 4});

const unreadDivider = style({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  marginTop: 8,
  color: 'accent',
  ...metaFont(),
  '--line': {type: 'backgroundColor', value: 'accent'}
});

const dividerLine = style({flexGrow: 1, height: 1, backgroundColor: '--line'});


export interface PostCardProps {
  post: Post;
  /** Show which group the post is in: on for the home and hashtag feeds, off in a group. */
  showGroup?: boolean;
  /** In a feed (the WAI-ARIA feed pattern): its position, from 1. */
  posInSet?: number;
  /** In a feed: the number of posts, or -1 while that isn't known. */
  setSize?: number;
  /**
   * The first post at or below the reader's "seen" marker: the "New since you last looked"
   * divider goes above it, and screen readers hear it with the post.
   */
  isFirstNew?: boolean;
  /** Called with the post's ID once the reader has deleted it. */
  onDeleted?: (postId: string) => void;
  /** The post's article element. */
  articleRef?: Ref<HTMLElement>;
  /** Show the comments from the start, as the post's own page does. */
  showComments?: boolean;
  /** With `showComments`: a comment a link points to, shown in place and focused. */
  commentTarget?: CommentTarget;
}

/**
 * A post: who wrote it, where and when, its body, and the actions the server says the reader
 * may take (`post.viewer`). Memoised, with plain props: in a feed, only the posts that changed
 * render again.
 */
export const PostCard = memo(function PostCard({
  post,
  showGroup = true,
  posInSet,
  setSize,
  isFirstNew = false,
  onDeleted,
  articleRef,
  showComments = false,
  commentTarget
}: PostCardProps) {
  const titleId = useId();
  const bodyId = useId();
  const dividerId = useId();
  const blocks = useMemo(() => parseBeaconMarkdown(post.body), [post.body]);
  // Images the body places show where they are; the rest in the grid; one viewer for all.
  const images = usePostImages(blocks, post.attachments);
  const [isEditing, setEditing] = useState(false);
  const menuButton = useRef<{focus(): void} | null>(null);
  const viewRef = useViewReport(post, articleRef);
  return (
    <article
      ref={viewRef}
      aria-labelledby={titleId}
      aria-describedby={
        [isFirstNew && dividerId, !isEditing && bodyId].filter(Boolean).join(' ') || undefined
      }
      tabIndex={posInSet === undefined ? undefined : 0}
      aria-posinset={posInSet}
      aria-setsize={setSize}
      data-post-id={post.id}
      className={article}>
      {isFirstNew && (
        <div id={dividerId} className={unreadDivider}>
          <span className={dividerLine} />
          <span>New since you last looked</span>
          <span className={dividerLine} />
        </div>
      )}
      <div className={card}>
        <div className={header}>
          <PersonAvatar
            name={post.author.displayName}
            id={post.author.id}
            photo={post.author.photo}
          />
          <div className={byline}>
            <Byline id={titleId} author={post.author} group={post.group} showGroup={showGroup} />
            <div className={metaRow}>
              <RelativeTime iso={post.createdAt} href={postHref(post.id)} />
              {post.editedAt && (
                <>
                  <span aria-hidden="true" className={metadata}>
                    ·
                  </span>
                  <span className={metadata}>Edited</span>
                </>
              )}
              {post.pinned && (
                <>
                  <span aria-hidden="true" className={metadata}>
                    ·
                  </span>
                  <span className={`${metadata} ${pinnedLabel}`}>
                    <PinOnIcon
                      styles={iconStyle({size: 'XS', color: 'neutral'})}
                      aria-hidden="true"
                    />
                    Pinned
                  </span>
                </>
              )}
              {post.viewer.saved && (
                <>
                  <span aria-hidden="true" className={metadata}>
                    ·
                  </span>
                  {/* Only the reader sees it: their Saved list has the post. */}
                  <span className={`${metadata} ${pinnedLabel}`}>
                    <BookmarkSingleFilledIcon
                      styles={iconStyle({size: 'XS', color: 'neutral'})}
                      aria-hidden="true"
                    />
                    Saved
                  </span>
                </>
              )}
              {post.viewer.muted && (
                <>
                  <span aria-hidden="true" className={metadata}>
                    ·
                  </span>
                  {/* Only the reader sees it: why the post's comments and mentions don't reach them. */}
                  <span className={`${metadata} ${pinnedLabel}`}>
                    <VolumeOffIcon
                      styles={iconStyle({size: 'XS', color: 'neutral'})}
                      aria-hidden="true"
                    />
                    <span>Muted</span>
                    <VisuallyHidden elementType="span">
                      : you won’t be notified about this post. Unmute it from the post’s actions.
                    </VisuallyHidden>
                  </span>
                </>
              )}
            </div>
          </div>
          {!isEditing && (
            <PostActions
              post={post}
              onDeleted={onDeleted}
              onEdit={() => setEditing(true)}
              menuButton={menuButton}
            />
          )}
        </div>
        <div id={bodyId}>
          {isEditing ? (
            <PostEditor
              post={post}
              onDone={() => {
                setEditing(false);
                // Back to where editing started.
                requestAnimationFrame(() => menuButton.current?.focus());
              }}
            />
          ) : (
            <BeaconMarkdown blocks={blocks} renderImage={images.renderImage} />
          )}
        </div>
        {!isEditing && (
          <PostMedia attachments={post.attachments} linkPreview={post.linkPreview} images={images} />
        )}
        {images.viewer}
        <PostEngagement
          post={post}
          showComments={showComments}
          commentTarget={commentTarget}
          questionId={bodyId}
        />
      </div>
    </article>
  );
});

/** Who wrote a post, linked, and the group it's in (left out inside the group itself). */
export function Byline({
  id,
  author,
  group,
  showGroup
}: {
  id: string;
  author: UserSummary;
  group: GroupRef;
  showGroup: boolean;
}) {
  return (
    <p id={id} className={names}>
      <Link href={personHref(author.id)} isStandalone isQuiet>
        {author.displayName}
      </Link>
      {showGroup && (
        <>
          {' in '}
          <Link href={groupHref(group.id)} isStandalone isQuiet>
            {group.name}
          </Link>
        </>
      )}
    </p>
  );
}

/**
 * The post's overflow menu: the reader's own settings (save, follow, mute), which every reader
 * has, then what `post.viewer` allows, then "Report…" on others' posts. Deleting asks first.
 */
function PostActions({
  post,
  onDeleted,
  onEdit,
  menuButton
}: {
  post: Post;
  onDeleted?: (postId: string) => void;
  onEdit: () => void;
  menuButton: Ref<{focus(): void}>;
}) {
  const queryClient = useQueryClient();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const settingsMenu = usePostSettingsMenu(post);
  const pollMenu = usePollMenu(post);
  const announcementMenu = useAnnouncementMenu(post);
  const reportMenu = useReportMenu({
    target: {kind: 'post', id: post.id},
    authorId: post.author.id,
    contentLabel: 'post'
  });

  const pin = useMutation({
    mutationFn: (pinned: boolean) => (pinned ? postsApi.pin(post.id) : postsApi.unpin(post.id)),
    onSuccess: updated => {
      storePost(queryClient, updated);
      toast('positive', updated.pinned ? 'Post pinned.' : 'Post unpinned.');
    },
    onError: (error, pinned) => {
      const reason = errorMessage(error, {
        pin_limit: 'A group can have 3 pinned posts at most. Unpin one first.',
        not_found: 'It may have been deleted.'
      });
      const what = pinned ? 'The post wasn’t pinned' : 'The post wasn’t unpinned';
      toast('negative', `${what}. ${reason}`, tryAgain(error, () => pin.mutate(pinned)));
    }
  });

  const remove = useMutation({
    mutationFn: () => postsApi.remove(post.id),
    onSuccess: () => {
      forgetPost(queryClient, post.id);
      toast('positive', 'Post deleted.');
      onDeleted?.(post.id);
    },
    onError: error =>
      toast(
        'negative',
        `The post wasn’t deleted. ${errorMessage(error, {
          not_found: 'It may have been deleted already.'
        })}`,
        tryAgain(error, () => remove.mutate())
      )
  });

  const {canEdit, canPin, canDelete} = post.viewer;
  const managing = [
    canEdit && (
      <MenuItem key="edit" id="edit" textValue="Edit">
        <EditIcon />
        <Text slot="label">Edit</Text>
      </MenuItem>
    ),
    canPin &&
      (post.pinned ? (
        <MenuItem key="unpin" id="unpin" textValue="Unpin">
          <PinOffIcon />
          <Text slot="label">Unpin</Text>
        </MenuItem>
      ) : (
        <MenuItem key="pin" id="pin" textValue="Pin">
          <PinOnIcon />
          <Text slot="label">Pin</Text>
        </MenuItem>
      )),
    ...pollMenu.items,
    ...announcementMenu.items,
    canDelete && (
      <MenuItem key="delete" id="delete" textValue="Delete">
        <DeleteIcon />
        <Text slot="label">Delete…</Text>
      </MenuItem>
    )
  ].filter(item => item !== false);
  return (
    <>
      <ActionMenu
        ref={menuButton as never}
        isQuiet
        aria-label={`Actions for the post by ${post.author.displayName}`}
        onAction={key => {
          if (
            settingsMenu.onAction(key) ||
            pollMenu.onAction(key) ||
            announcementMenu.onAction(key) ||
            reportMenu.onAction(key)
          ) {
            return;
          }
          if (key === 'edit') onEdit();
          else if (key === 'pin' || key === 'unpin') pin.mutate(key === 'pin');
          else if (key === 'delete') setConfirmingDelete(true);
        }}>
        <MenuSection key="yours" aria-label="Your settings for this post">
          {settingsMenu.items}
        </MenuSection>
        {managing.length > 0 && (
          <MenuSection key="manage" aria-label="Manage the post">
            {managing}
          </MenuSection>
        )}
        {reportMenu.items.length > 0 && (
          <MenuSection key="report" aria-label="Report the post">
            {reportMenu.items}
          </MenuSection>
        )}
      </ActionMenu>
      <DialogContainer onDismiss={() => setConfirmingDelete(false)}>
        {confirmingDelete && (
          <AlertDialog
            title="Delete this post?"
            variant="destructive"
            primaryActionLabel="Delete"
            cancelLabel="Cancel"
            onPrimaryAction={() => remove.mutate()}>
            {`It will be removed from ${post.group.name} for everyone. You can’t undo this.`}
          </AlertDialog>
        )}
      </DialogContainer>
      {pollMenu.dialog}
      {announcementMenu.dialog}
      {reportMenu.dialog}
    </>
  );
}
