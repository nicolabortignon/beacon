import type {Post} from '@beacon/core';
import {
  ActionMenu,
  AlertDialog,
  DialogContainer,
  Link,
  MenuItem,
  Text
} from '@react-spectrum/s2';
import DeleteIcon from '@react-spectrum/s2/icons/Delete';
import EditIcon from '@react-spectrum/s2/icons/Edit';
import PinOffIcon from '@react-spectrum/s2/icons/PinOff';
import PinOnIcon from '@react-spectrum/s2/icons/PinOn';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {type ReactNode, type Ref, useId, useMemo, useRef, useState} from 'react';
import {Initials} from '../app/Initials';
import {PostEditor} from '../composer';
import {errorMessage} from '../lib/errors';
import {groupHref, personHref, postHref} from '../lib/links';
import {parseBeaconMarkdown} from '../lib/markdown';
import {forgetPost, isPendingPost, postsApi, storePost} from '../lib/posts';
import {toast} from '../lib/toast';
import {BeaconMarkdown} from './BeaconMarkdown';
import {metadata, RelativeTime} from './RelativeTime';

const card = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 16,
  borderRadius: 'lg',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  backgroundColor: 'layer-2',
  outlineStyle: {default: 'none', ':focus-visible': 'solid'},
  outlineWidth: 2,
  outlineOffset: 2,
  outlineColor: 'focus-ring'
});

const pendingCard = style({opacity: 0.6});

const header = style({display: 'flex', alignItems: 'start', gap: 12});

const byline = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  flexGrow: 1,
  minWidth: 0
});

const names = style({font: 'ui', color: 'gray-700', margin: 0});

const metaRow = style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4});

const pinnedLabel = style({display: 'inline-flex', alignItems: 'center', gap: 4});


export interface PostCardProps {
  post: Post;
  /** Show which group the post is in: on for the home and hashtag feeds, off in a group. */
  showGroup?: boolean;
  /** In a feed (the WAI-ARIA feed pattern): its position, and the number of posts (-1: unknown). */
  feedPosition?: {posInSet: number; setSize: number};
  /** Shown at the top of the post's article, e.g. the "new since you last looked" divider. */
  before?: ReactNode;
  /** Called with the post's ID once the reader has deleted it. */
  onDeleted?: (postId: string) => void;
  /** The post's article element. */
  articleRef?: Ref<HTMLElement>;
}

/**
 * A post: who wrote it, where and when, its body, and the actions the server says the reader
 * may take (`post.viewer`).
 */
export function PostCard({
  post,
  showGroup = true,
  feedPosition,
  before,
  onDeleted,
  articleRef
}: PostCardProps) {
  const titleId = useId();
  const bodyId = useId();
  const blocks = useMemo(() => parseBeaconMarkdown(post.body), [post.body]);
  const pending = isPendingPost(post);
  const [isEditing, setEditing] = useState(false);
  const menuButton = useRef<{focus(): void} | null>(null);
  return (
    <article
      ref={articleRef}
      aria-labelledby={titleId}
      aria-describedby={isEditing ? undefined : bodyId}
      aria-busy={pending || undefined}
      tabIndex={feedPosition ? 0 : undefined}
      aria-posinset={feedPosition?.posInSet}
      aria-setsize={feedPosition?.setSize}
      data-post-id={post.id}
      className={style({display: 'flex', flexDirection: 'column', gap: 8})}>
      {before}
      <div className={`${card}${pending ? ` ${pendingCard}` : ''}`}>
        <div className={header}>
          <Initials name={post.author.displayName} />
          <div className={byline}>
            <p id={titleId} className={names}>
              <Link href={personHref(post.author.id)} isStandalone isQuiet>
                {post.author.displayName}
              </Link>
              {showGroup && (
                <>
                  {' in '}
                  <Link href={groupHref(post.group.id)} isStandalone isQuiet>
                    {post.group.name}
                  </Link>
                </>
              )}
            </p>
            <div className={metaRow}>
              {pending ? (
                <span className={metadata}>Posting…</span>
              ) : (
                <RelativeTime iso={post.createdAt} href={postHref(post.id)} />
              )}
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
            </div>
          </div>
          {!pending && !isEditing && (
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
            <BeaconMarkdown blocks={blocks} />
          )}
        </div>
      </div>
    </article>
  );
}

/** The post's overflow menu, with only what `post.viewer` allows. Deleting asks first. */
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
      toast('negative', `${what}. ${reason}`);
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
        })}`
      )
  });

  const {canEdit, canPin, canDelete} = post.viewer;
  if (!canEdit && !canPin && !canDelete) return null;
  return (
    <>
      <ActionMenu
        ref={menuButton as never}
        isQuiet
        aria-label={`Actions for the post by ${post.author.displayName}`}
        onAction={key => {
          if (key === 'edit') onEdit();
          else if (key === 'pin' || key === 'unpin') pin.mutate(key === 'pin');
          else if (key === 'delete') setConfirmingDelete(true);
        }}>
        {[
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
          canDelete && (
            <MenuItem key="delete" id="delete" textValue="Delete">
              <DeleteIcon />
              <Text slot="label">Delete…</Text>
            </MenuItem>
          )
        ].filter(Boolean)}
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
    </>
  );
}
