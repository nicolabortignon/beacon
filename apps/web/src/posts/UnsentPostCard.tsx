import {type Attachment, parseBeaconMarkdown} from '@beacon/core';
import {
  AlertDialog,
  Button,
  ButtonGroup,
  DialogContainer,
  ProgressCircle
} from '@react-spectrum/s2';
import AlertTriangleIcon from '@react-spectrum/s2/icons/AlertTriangle';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useQueryClient} from '@tanstack/react-query';
import {useId, useMemo, useRef, useState} from 'react';
import {DraftEditor} from '../composer';
import {
  discardUnsentPost,
  retryUnsentPost,
  risksTwoPosts,
  type UnsentPost,
  type UnsentVersion
} from '../lib/unsent';
import {metaFont} from '../ui/meta' with {type: 'macro'};
import {PersonAvatar} from '../ui/PersonAvatar';
import {BeaconMarkdown} from './BeaconMarkdown';
import {UnsentPollPreview} from './engagement/poll/UnsentPollPreview';
import {PostMedia} from './media/PostMedia';
import {usePostImages} from './media/usePostImages';
import {Byline, byline, card, header, metaRow} from './PostCard';
import {metadata} from './RelativeTime';

const NO_ATTACHMENTS: readonly Attachment[] = [];

const status = style({display: 'inline-flex', alignItems: 'center', gap: 4});

const notPosted = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  ...metaFont(),
  color: 'negative'
});

const reason = style({font: 'body-sm', color: 'body', margin: 0});

export interface UnsentPostCardProps {
  unsent: UnsentPost;
  showGroup?: boolean;
  /** In a feed: its position, and the number of posts (-1: unknown). */
  posInSet?: number;
  setSize?: number;
  /** Called with the published post's ID, when sending it again worked. */
  onPosted?: (postId: string) => void;
  /** Called once the reader has discarded it. */
  onDiscarded?: () => void;
}

/**
 * A post the reader wrote that isn't published: "Posting…" while it's being sent; "Not posted",
 * with the reason, when the server refused it, to send again (Retry), change (Edit) or drop
 * (Discard). Its text stays until one of those succeeds. When the last try may have been posted
 * after all, sending a changed version asks first: both could end up live.
 */
export function UnsentPostCard({
  unsent,
  showGroup = true,
  posInSet,
  setSize,
  onPosted,
  onDiscarded
}: UnsentPostCardProps) {
  const queryClient = useQueryClient();
  const titleId = useId();
  const statusId = useId();
  const reasonId = useId();
  const bodyId = useId();
  const articleRef = useRef<HTMLElement>(null);
  const blocks = useMemo(() => parseBeaconMarkdown(unsent.body), [unsent.body]);
  const images = usePostImages(blocks, unsent.attachments ?? NO_ATTACHMENTS);
  const [isEditing, setEditing] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // An edited version waiting for the reader to say it may go, though both could be posted.
  const [riskyVersion, setRiskyVersion] = useState<UnsentVersion | null>(null);
  const failed = unsent.status === 'failed';

  async function send(version?: UnsentVersion) {
    setEditing(false);
    // The buttons go while it's being sent: focus stays on the post.
    articleRef.current?.focus();
    const post = await retryUnsentPost(queryClient, unsent.id, version);
    if (post) onPosted?.(post.id);
  }

  return (
    <article
      ref={articleRef}
      aria-labelledby={titleId}
      aria-describedby={
        [statusId, failed && reasonId, !isEditing && bodyId].filter(Boolean).join(' ')
      }
      aria-busy={!failed || undefined}
      tabIndex={posInSet === undefined ? undefined : 0}
      aria-posinset={posInSet}
      aria-setsize={setSize}
      data-unsent-id={unsent.id}
      className={card}>
      <div className={header}>
        <PersonAvatar
          name={unsent.author.displayName}
          id={unsent.author.id}
          photo={unsent.author.photo}
        />
        <div className={byline}>
          <Byline id={titleId} author={unsent.author} group={unsent.group} showGroup={showGroup} />
          <div id={statusId} className={metaRow}>
            {failed ? (
              <span className={notPosted}>
                <AlertTriangleIcon
                  aria-hidden="true"
                  styles={iconStyle({size: 'XS', color: 'negative'})}
                />
                Not posted
              </span>
            ) : (
              <span className={status}>
                <span aria-hidden="true" className={style({display: 'inline-flex'})}>
                  <ProgressCircle isIndeterminate size="S" aria-label="Posting" />
                </span>
                <span className={metadata}>Posting…</span>
              </span>
            )}
          </div>
        </div>
      </div>
      {failed && (
        <p id={reasonId} className={reason}>
          {unsent.error}
        </p>
      )}
      <div id={bodyId}>
        {isEditing ? (
          <DraftEditor
            body={unsent.body}
            allowsEmpty={(unsent.attachments?.length ?? 0) > 0}
            attachments={unsent.attachments}
            poll={unsent.poll ?? null}
            onSubmit={(body, poll) => {
              const version = {body, poll};
              if (risksTwoPosts(unsent, version)) setRiskyVersion(version);
              else void send(version);
            }}
            onCancel={() => {
              setEditing(false);
              articleRef.current?.focus();
            }}
          />
        ) : (
          <BeaconMarkdown blocks={blocks} renderImage={images.renderImage} />
        )}
      </div>
      {!isEditing && unsent.attachments && (
        <PostMedia attachments={unsent.attachments} images={images} />
      )}
      {images.viewer}
      {unsent.poll && !isEditing && <UnsentPollPreview poll={unsent.poll} />}
      {failed && !isEditing && (
        <ButtonGroup>
          <Button variant="secondary" onPress={() => void send()}>
            Retry
          </Button>
          <Button variant="secondary" onPress={() => setEditing(true)}>
            Edit
          </Button>
          <Button
            variant="secondary"
            fillStyle="outline"
            onPress={() => setConfirmingDiscard(true)}>
            Discard…
          </Button>
        </ButtonGroup>
      )}
      <DialogContainer onDismiss={() => setRiskyVersion(null)}>
        {riskyVersion !== null && (
          <AlertDialog
            title="Send this version?"
            variant="warning"
            primaryActionLabel="Send"
            cancelLabel="Cancel"
            onPrimaryAction={() => void send(riskyVersion)}>
            {`Your earlier try may have been posted in ‘${unsent.group.name}’. ` +
              'If it was, both will be posted.'}
          </AlertDialog>
        )}
      </DialogContainer>
      <DialogContainer onDismiss={() => setConfirmingDiscard(false)}>
        {confirmingDiscard && (
          <AlertDialog
            title="Discard this post?"
            variant="destructive"
            primaryActionLabel="Discard"
            cancelLabel="Keep"
            onPrimaryAction={() => {
              discardUnsentPost(queryClient, unsent.id);
              onDiscarded?.();
            }}>
            Its text will be gone. You can’t undo this.
          </AlertDialog>
        )}
      </DialogContainer>
    </article>
  );
}
