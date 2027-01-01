// The reader's pending company announcements, pinned above the home feed with Aston's native
// AnnouncementBanner, newest published first, until they acknowledge or dismiss each one. Nothing
// shows while there are none, or while they load. Home keeps them up to date
// (usePendingAnnouncementsUpdates).

import type { Announcement } from '@beacon/core';
import { AnnouncementBanner, announcementDoneMessage, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AccessibilityInfo, Alert, View } from 'react-native';
import { ACKNOWLEDGE_GONE_MESSAGE, acknowledgeFailureDialog, bannerOf } from '@/lib/announcements';
import { useApi } from '@/lib/session';
import { usePendingAnnouncements, type AcknowledgeOutcome } from '@/lib/usePendingAnnouncements';
import { useNow } from '@/lib/useNow';

const announce = (message: string) => AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });

/**
 * What the reader hears or sees once their acknowledgement has settled: the banner has gone, so the
 * screen says so (never before the server has answered); an alert says why when it stays.
 */
function tellOutcome(announcement: Announcement, outcome: AcknowledgeOutcome) {
  switch (outcome.kind) {
    case 'acknowledged':
      announce(announcementDoneMessage(announcement.requiresAcknowledgement));
      return;
    case 'gone':
      announce(ACKNOWLEDGE_GONE_MESSAGE);
      return;
    case 'failed': {
      // Nothing opens when the session ended: sign-in is already showing.
      const dialog = acknowledgeFailureDialog(announcement, outcome.error);
      if (dialog !== null) Alert.alert(dialog.title, dialog.message, undefined, { cancelable: true });
      return;
    }
    case 'busy':
      return;
  }
}

export function PinnedAnnouncements() {
  const api = useApi();
  const router = useRouter();
  const { spacing } = useTheme();
  const now = useNow();
  const { items, acknowledgingIds, acknowledge } = usePendingAnnouncements(api);
  // An answer that arrives after Home has gone (signing out removes it) says nothing.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (items.length === 0) return null;
  return (
    <View style={{ gap: spacing[300], marginBottom: spacing[300] }}>
      {items.map((announcement) => (
        <AnnouncementBanner
          key={announcement.id}
          {...bannerOf(announcement, now)}
          onOpen={() => router.push({ pathname: '/posts/[id]', params: { id: announcement.postId } })}
          isAcknowledging={acknowledgingIds.has(announcement.id)}
          onAcknowledge={() => {
            void acknowledge(announcement).then((outcome) => {
              if (mounted.current) tellOutcome(announcement, outcome);
            });
          }}
        />
      ))}
    </View>
  );
}
