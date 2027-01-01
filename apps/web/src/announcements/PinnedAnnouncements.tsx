import type {Announcement} from '@beacon/core';
import {useMutation, useMutationState, useQuery, useQueryClient} from '@tanstack/react-query';
import {useMemo} from 'react';
import {
  ACKNOWLEDGE_MUTATION_KEY,
  announcementKeys,
  announcementsApi,
  bannerOf,
  dropPending,
  PENDING_ANNOUNCEMENTS_REFRESH_MS,
  pendingAnnouncementsQuery,
  storeAnnouncement
} from '../lib/announcements';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {toast} from '../lib/toast';
import {useLivePollInterval} from '../live';
import {AnnouncementStrip} from '../ui/AnnouncementBanner';

const ACKNOWLEDGE_KEY = ACKNOWLEDGE_MUTATION_KEY;

/** Whether the announcement is gone for the reader anyway: ended, un-published or deleted. */
function isGoneAnyway(error: unknown): boolean {
  const problem = problemOf(error);
  return problem?.status === 404 || problem?.code === 'announcement_ended';
}

/**
 * Acknowledges (or dismisses) a pending announcement. Its banner shows progress meanwhile and
 * leaves once the server has recorded it, or at once if it has ended or gone; so screen readers
 * never hear "acknowledged" before a failure. If the server refuses, or can't be reached (it fails
 * at once while offline, and gives up after a while), the banner stays and a toast says why.
 *
 * The cached pending list drops it as soon as the server answers, and is checked again after each
 * answer (cancelling any check still on its way), so a check made before the server recorded it
 * can't bring it back.
 */
function useAcknowledge() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ACKNOWLEDGE_KEY,
    mutationFn: (announcement: Announcement) => announcementsApi.acknowledge(announcement.id),
    // Offline, fail at once rather than wait, paused, with the banner showing progress.
    networkMode: 'always',
    onSuccess: acknowledged => {
      storeAnnouncement(queryClient, acknowledged);
      dropPending(queryClient, acknowledged.id);
    },
    onError: (error, announcement) => {
      if (isGoneAnyway(error)) {
        dropPending(queryClient, announcement.id);
        return;
      }
      const what = announcement.requiresAcknowledgement
        ? 'The announcement wasn’t acknowledged'
        : 'The announcement wasn’t dismissed';
      const reason = errorMessage(error, {
        forbidden: 'You can’t acknowledge your own announcement.'
      });
      toast('negative', `${what}. ${reason}`);
    },
    onSettled: () => queryClient.invalidateQueries({queryKey: announcementKeys.pending()})
  });
}

/**
 * The reader's pending announcements, pinned above the home feed (Aston's AnnouncementStrip),
 * newest published first, until they acknowledge or dismiss each one. Nothing shows when there
 * are none, or while they load. The realtime stream brings new and ended ones as they happen, and
 * the regular check slows to every five minutes while it's live.
 */
export function PinnedAnnouncements() {
  const refetchInterval = useLivePollInterval(PENDING_ANNOUNCEMENTS_REFRESH_MS);
  const pending = useQuery({...pendingAnnouncementsQuery, refetchInterval});
  const acknowledge = useAcknowledge();
  const inFlight = useMutationState({
    filters: {mutationKey: ACKNOWLEDGE_KEY, status: 'pending'},
    select: mutation => (mutation.state.variables as Announcement).id
  });
  const items = pending.data?.items;
  const banners = useMemo(() => (items ?? []).map(bannerOf), [items]);
  const acknowledgingIds = useMemo(() => new Set(inFlight), [inFlight]);
  return (
    <AnnouncementStrip
      announcements={banners}
      acknowledgingIds={acknowledgingIds}
      onAcknowledge={id => {
        const announcement = items?.find(item => item.id === id);
        if (announcement) acknowledge.mutate(announcement);
      }}
    />
  );
}
