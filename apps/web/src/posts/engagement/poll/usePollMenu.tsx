import type {Post} from '@beacon/core';
import {AlertDialog, DialogContainer, MenuItem, Text} from '@react-spectrum/s2';
import LockIcon from '@react-spectrum/s2/icons/Lock';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {type Key, type ReactElement, type ReactNode, useState} from 'react';
import {engagementApi} from '../../../lib/engagementApi';
import {errorMessage} from '../../../lib/errors';
import {toast, tryAgain} from '../../../lib/toast';
import {writeOverFetches} from '../cacheWrites';
import {patchCachedPost, postFilters} from '../postCache';
import {isPollClosed} from './pollFormat';

const CLOSE_POLL = 'close-poll';

export interface PollMenu {
  /** Items for the post's menu: "Close poll…", when the server allows it and the poll is open. */
  items: ReactElement[];
  /** Handles the menu's action if it's one of these items; false otherwise. */
  onAction: (key: Key) => boolean;
  /** The confirmation, to render next to the menu. */
  dialog: ReactNode;
}

/**
 * "Close poll" for a post's overflow menu (see PostCard.tsx), for the post's author and the
 * group's admins and moderators (`poll.viewer.canClose`). It asks first, since a poll can't open
 * again.
 */
export function usePollMenu(post: Post): PollMenu {
  const queryClient = useQueryClient();
  const [isConfirming, setConfirming] = useState(false);
  const close = useMutation({
    mutationFn: () => engagementApi.closePoll(post.id),
    onSuccess: async poll => {
      await writeOverFetches(queryClient, postFilters(post.id), () =>
        patchCachedPost(queryClient, post.id, current => ({...current, poll}))
      );
      toast('positive', 'Poll closed.');
    },
    onError: error =>
      toast(
        'negative',
        `The poll wasn’t closed. ${errorMessage(error, {
          group_archived: 'The group has been archived, so its polls can’t change.',
          forbidden: 'You can’t close this poll.',
          not_found: 'It may have been deleted.'
        })}`,
        tryAgain(error, () => close.mutate())
      )
  });

  const canClose = post.poll !== null && post.poll.viewer.canClose && !isPollClosed(post.poll);
  return {
    items: canClose
      ? [
          <MenuItem key={CLOSE_POLL} id={CLOSE_POLL} textValue="Close poll">
            <LockIcon />
            <Text slot="label">Close poll…</Text>
          </MenuItem>
        ]
      : [],
    onAction: key => {
      if (key !== CLOSE_POLL) return false;
      setConfirming(true);
      return true;
    },
    dialog: (
      <DialogContainer onDismiss={() => setConfirming(false)}>
        {isConfirming && (
          <AlertDialog
            title="Close this poll?"
            variant="confirmation"
            primaryActionLabel="Close poll"
            cancelLabel="Cancel"
            onPrimaryAction={() => close.mutate()}>
            Nobody will be able to vote or change their vote after this. You can’t undo it.
          </AlertDialog>
        )}
      </DialogContainer>
    )
  };
}
