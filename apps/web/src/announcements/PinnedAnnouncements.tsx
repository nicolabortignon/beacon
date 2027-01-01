import type {Announcement} from '@beacon/core';
import {LinkButton} from '@react-spectrum/s2';
import {useMutation, useMutationState, useQuery, useQueryClient} from '@tanstack/react-query';
import {useMemo} from 'react';
import {
  announcementKeys,
  announcementsApi,
  bannerOf,
  dropPending,
  pendingAnnouncementsQuery,
  restorePending,
  storeAnnouncement
} from '../lib/announcements';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {toast} from '../lib/toast';
import {AnnouncementStrip} from '../ui/AnnouncementBanner';

const ACKNOWLEDGE_KEY = ['announcements', 'acknowledge'] as const;

/** Whether the announcement is gone for the reader anyway: ended, un-published or deleted. */
function isGoneAnyway(error: unknown): boolean {
  const problem = problemOf(error);
  return problem?.status === 404 || problem?.code === 'announcement_ended';
}

/**
 * Acknowledges (or dismisses) a pending announcement, removing it from the pinned list at once.
 * If the server refuses, it comes back, and a toast says why; if it has ended or gone meanwhile,
 * it stays gone. The pending list is checked again once the last acknowledgement on its way has
 * an answer (an earlier check could still have those on their way).
 */
function useAcknowledge() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ACKNOWLEDGE_KEY,
    mutationFn: (id: string) => announcementsApi.acknowledge(id),
    onMutate: async id => {
      await queryClient.cancelQueries({queryKey: announcementKeys.pending()});
      return {dropped: dropPending(queryClient, id)};
    },
    onSuccess: announcement => storeAnnouncement(queryClient, announcement),
    onError: (error, _id, context) => {
      if (isGoneAnyway(error)) return;
      const dropped: Announcement | undefined = context?.dropped;
      if (dropped) restorePending(queryClient, dropped);
      const what =
        dropped?.requiresAcknowledgement === false
          ? 'The announcement wasn’t dismissed'
          : 'The announcement wasn’t acknowledged';
      toast(
        'negative',
        `${what}. ${errorMessage(error, {forbidden: 'You can’t acknowledge your own announcement.'})}`
      );
    },
    onSettled: () => {
      if (queryClient.isMutating({mutationKey: ACKNOWLEDGE_KEY}) === 1) {
        void queryClient.invalidateQueries({queryKey: announcementKeys.pending()});
      }
    }
  });
}

/**
 * The reader's pending announcements, pinned above the home feed (Aston's AnnouncementStrip),
 * newest published first, until they acknowledge or dismiss each one. Nothing shows when there
 * are none, or while they load. Announcements whose acknowledgement is on its way stay hidden,
 * even if a check of the list made meanwhile still has them.
 */
export function PinnedAnnouncements() {
  const pending = useQuery(pendingAnnouncementsQuery);
  const acknowledge = useAcknowledge();
  const inFlight = useMutationState({
    filters: {mutationKey: ACKNOWLEDGE_KEY, status: 'pending'},
    select: mutation => mutation.state.variables as string
  });
  const banners = useMemo(() => {
    const hidden = new Set(inFlight);
    return (pending.data?.items ?? []).filter(item => !hidden.has(item.id)).map(bannerOf);
  }, [pending.data, inFlight]);
  return <AnnouncementStrip announcements={banners} onAcknowledge={id => acknowledge.mutate(id)} />;
}

/** For those who may publish announcements (the server says): the way to all of them. */
export function AnnouncementsLink() {
  const canPublish = useQuery({
    ...pendingAnnouncementsQuery,
    select: data => data.viewerCanPublish
  }).data;
  if (!canPublish) return null;
  return (
    <LinkButton href="/announcements" variant="secondary">
      Announcements
    </LinkButton>
  );
}
