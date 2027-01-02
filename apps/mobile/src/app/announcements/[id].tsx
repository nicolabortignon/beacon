// One announcement (`GET /announcements/{id}`), for its author and the organisation's owners and
// admins: how many of its audience have acknowledged it (or dismissed it), who has and who hasn't, a
// page at a time, and ending or unpublishing it, after asking. Anyone else who can read it is told
// who can see the report. Owners and admins reach the list of every announcement from here: the app
// has no admin area.

import { acknowledgementWords, type AcknowledgementEntry, type AcknowledgementStatus, type Announcement, type AnnouncementReport } from '@beacon/core';
import { Button, ListGroup, ListItem, Meter, ProgressCircle, SegmentedControl, Text, useShowToast, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { AccessibilityInfo, Alert, View } from 'react-native';
import { AnnouncementStatus } from '@/components/announcements/AnnouncementStatus';
import { EmptyState } from '@/components/EmptyState';
import { PeopleList } from '@/components/engagement/PeopleList';
import { ErrorNotice } from '@/components/ErrorNotice';
import { Icon } from '@/components/Icon';
import { StackScroll } from '@/components/Screen';
import { ANNOUNCEMENT_GONE, actionFailureDialog, announcementsStore, reportEmptyState, reportMeter, reportSegments } from '@/lib/announcements';
import { endAnnouncement, getAnnouncement, listAcknowledgements, unpublishAnnouncement } from '@/lib/announcementsApi';
import type { ApiError } from '@/lib/api';
import { usePagedList } from '@/lib/engagement/usePagedList';
import { useApi } from '@/lib/session';
import { formatDateTime, formatTimeAgo, parseTime } from '@/lib/time';
import { failureText, tryAgain } from '@/lib/toast';
import { useNow } from '@/lib/useNow';

const announce = (message: string) => AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });

const isGone = (error: ApiError) => error.kind === 'http' && error.status === 404;

/** Long enough for the render that removes a button to land before focus moves. */
const FOCUS_AFTER_CHANGE_MS = 100;

type TitleRef = RefObject<ComponentRef<typeof View> | null>;

/**
 * Screen readers' focus on the announcement's title, then `message` read out after it: for actions
 * that remove the button they were on (End). Nothing happens once the screen has gone.
 */
function useFocusTitle(title: TitleRef): (message: string) => void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return useCallback(
    (message: string) => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        if (title.current === null) return;
        AccessibilityInfo.sendAccessibilityEvent(title.current, 'focus');
        announce(message);
      }, FOCUS_AFTER_CHANGE_MS);
    },
    [title],
  );
}

type ScreenState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly announcement: Announcement }
  | { readonly status: 'error'; readonly error: ApiError };

export default function AnnouncementScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { spacing } = useTheme();
  const [state, setState] = useState<ScreenState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const title: TitleRef = useRef(null);
  const focusTitle = useFocusTitle(title);

  // Only the latest load's answer is used (reloads can overlap), and none once the screen has gone.
  const loads = useRef(0);
  useEffect(
    () => () => {
      loads.current += 1;
    },
    [],
  );
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const mine = ++loads.current;
      const result = await getAnnouncement(api, id, signal);
      if (mine !== loads.current) return;
      if (result.ok) setState({ status: 'loaded', announcement: result.data });
      // A failed reload keeps the report on screen, unless the announcement has gone.
      else if (result.error.kind !== 'aborted') {
        const { error } = result;
        setState((current) => (current.status === 'loaded' && !isGone(error) ? current : { status: 'error', error }));
      }
    },
    [api, id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  // Announcements changed (the realtime stream says one was published, ended or acknowledged, or the
  // reader changed one): the report loads again, so it says when it has ended.
  useEffect(() => announcementsStore.onInvalidate(() => void load()), [load]);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };
  const changed = useCallback((announcement: Announcement) => setState({ status: 'loaded', announcement }), []);

  if (state.status === 'loaded' && state.announcement.report !== null) {
    return <Report announcement={state.announcement} report={state.announcement.report} onChanged={changed} reload={load} title={title} focusTitle={focusTitle} />;
  }

  return (
    <StackScroll refreshing={refreshing} onRefresh={refresh}>
      {state.status === 'loaded' ? (
        <>
          <Summary announcement={state.announcement} title={title} />
          <Text>Only its author and your organisation’s owners and admins can see who has acknowledged it.</Text>
          <Actions announcement={state.announcement} onChanged={changed} focusTitle={focusTitle} />
          <Links announcement={state.announcement} />
        </>
      ) : state.status === 'loading' ? (
        <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
          <ProgressCircle label="Loading the announcement" />
        </View>
      ) : isGone(state.error) ? (
        <View style={{ minHeight: 320 }}>
          <EmptyState icon="pin" title="This announcement isn’t available" description={ANNOUNCEMENT_GONE} />
        </View>
      ) : (
        <ErrorNotice error={state.error} onRetry={refresh} />
      )}
    </StackScroll>
  );
}

/** Its title, live or ended, who published it where, and when. */
function Summary({ announcement, title }: { announcement: Announcement; title: TitleRef }) {
  const { spacing } = useTheme();
  const { author, group, publishedAt, endedAt } = announcement;
  const published = parseTime(publishedAt);
  const ended = parseTime(endedAt);
  return (
    <View style={{ gap: spacing[200] }}>
      <AnnouncementStatus endedAt={endedAt} />
      {/* One header element, which screen readers' focus can be moved to (see useFocusTitle). */}
      <View ref={title} accessible accessibilityRole="header">
        <Text variant="heading">{announcement.title}</Text>
      </View>
      <View style={{ gap: spacing[50] }}>
        <Text variant="meta">{`Published by ${author.displayName} in ${group.name}${published === null ? '' : `, ${formatDateTime(published)}`}`}</Text>
        {ended !== null ? <Text variant="meta">{`Ended ${formatDateTime(ended)}`}</Text> : null}
      </View>
    </View>
  );
}

/** The post, and for owners and admins (who may unpublish) the list of every announcement. */
function Links({ announcement }: { announcement: Announcement }) {
  const router = useRouter();
  const { colors } = useTheme();
  return (
    <ListGroup>
      <ListItem
        title="Open the post"
        leading={<Icon name="compose" color={colors.neutralContent} />}
        chevron
        onPress={() => router.push({ pathname: '/posts/[id]', params: { id: announcement.postId } })}
        accessibilityHint="Opens the announcement’s post, with everything it says"
      />
      {announcement.viewer.canUnpublish ? (
        <ListItem
          title="All announcements"
          leading={<Icon name="pin" color={colors.neutralContent} />}
          chevron
          onPress={() => router.push('/announcements')}
          accessibilityHint="Lists every announcement, live and ended"
        />
      ) : null}
    </ListGroup>
  );
}

/** Ending and unpublishing, as the server allows, each after asking. */
function Actions({
  announcement,
  onChanged,
  focusTitle,
}: {
  announcement: Announcement;
  onChanged: (announcement: Announcement) => void;
  /** Moves screen readers to the title, then says `message`: End removes the button they were on. */
  focusTitle: (message: string) => void;
}) {
  const api = useApi();
  const router = useRouter();
  const { spacing } = useTheme();
  const showToast = useShowToast();
  const [busy, setBusy] = useState<'end' | 'unpublish' | null>(null);
  const { canEnd, canUnpublish } = announcement.viewer;
  if (!canEnd && !canUnpublish) return null;

  /** Nothing shows once the session has ended: sign-in is already showing. */
  const showFailure = (what: string, error: ApiError, retry: () => void) => {
    const message = failureText(actionFailureDialog(what, error));
    if (message !== null) showToast('negative', message, tryAgain(error, retry));
  };

  const end = async () => {
    setBusy('end');
    const result = await endAnnouncement(api, announcement.id);
    setBusy(null);
    if (!result.ok) {
      showFailure('The announcement wasn’t ended', result.error, end);
      return;
    }
    onChanged(result.data);
    // It leaves everyone's Home, the reader's too if it was pinned there.
    announcementsStore.invalidate();
    focusTitle('Announcement ended.');
  };

  const unpublish = async () => {
    setBusy('unpublish');
    const result = await unpublishAnnouncement(api, announcement.id);
    setBusy(null);
    if (!result.ok) {
      showFailure('The announcement wasn’t unpublished', result.error, unpublish);
      return;
    }
    announcementsStore.invalidate();
    showToast('positive', 'Announcement unpublished.');
    // Its report is gone: back to the list of announcements, which checks again (or to a new one).
    router.dismissTo('/announcements');
  };

  const confirmEnd = () =>
    Alert.alert(
      'End this announcement?',
      'It will be unpinned for everyone, and nobody else can acknowledge it. The post stays, and so does this report.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'End announcement', onPress: () => void end() },
      ],
      // Back closes it on Android, as Cancel does.
      { cancelable: true },
    );

  const confirmUnpublish = () =>
    Alert.alert(
      'Unpublish this announcement?',
      'It will be unpinned for everyone, and its report will be gone. The post stays as an ordinary post, which you can publish again; acknowledgements would start afresh.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Unpublish', style: 'destructive', onPress: () => void unpublish() },
      ],
      { cancelable: true },
    );

  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[200] }}>
      {canEnd ? (
        <Button variant="secondary" isPending={busy === 'end'} onPress={confirmEnd} accessibilityHint="Unpins it for everyone, after asking you">
          End announcement…
        </Button>
      ) : null}
      {canUnpublish ? (
        <Button variant="secondary" isPending={busy === 'unpublish'} onPress={confirmUnpublish} accessibilityHint="Takes it back and removes its report, after asking you">
          Unpublish…
        </Button>
      ) : null}
    </View>
  );
}

/** How many have acknowledged it, then who has and who hasn't, a segment each, a page at a time. */
function Report({
  announcement,
  report,
  onChanged,
  reload,
  title,
  focusTitle,
}: {
  announcement: Announcement;
  report: AnnouncementReport;
  onChanged: (announcement: Announcement) => void;
  reload: () => Promise<void>;
  title: TitleRef;
  focusTitle: (message: string) => void;
}) {
  const api = useApi();
  const { spacing } = useTheme();
  const now = useNow();
  const [status, setStatus] = useState<AcknowledgementStatus>('acknowledged');
  const { id } = announcement;
  const load = useCallback((cursor: string | null, signal: AbortSignal) => listAcknowledgements(api, id, status, { cursor }, signal), [api, id, status]);
  const list = usePagedList<AcknowledgementEntry>(load, (entry) => entry.user.id);
  const refreshList = list.refresh;
  // Pulling to refresh brings the counts up to date too.
  const refresh = useCallback(() => {
    void reload();
    refreshList();
  }, [reload, refreshList]);
  const { done, verb } = acknowledgementWords(announcement);
  const empty = reportEmptyState(announcement, report, status);

  const header = (
    <View style={{ gap: spacing[400], paddingHorizontal: spacing[200], paddingBottom: spacing[300] }}>
      <Summary announcement={announcement} title={title} />
      <Meter {...reportMeter(announcement, report)} />
      <Actions announcement={announcement} onChanged={onChanged} focusTitle={focusTitle} />
      <Links announcement={announcement} />
      {/* Its label names it for screen readers; the segments' words say the rest. */}
      <SegmentedControl label={`Who has ${verb} it`} options={reportSegments(announcement, report)} value={status} onChange={setStatus} />
    </View>
  );

  return (
    <PeopleList
      list={{ ...list, refresh }}
      personOf={(entry) => entry.user}
      metaOf={(entry) => {
        const at = parseTime(entry.acknowledgedAt);
        return at === null ? null : `${done} ${formatTimeAgo(at, now)}`;
      }}
      header={header}
      loadingLabel={status === 'acknowledged' ? `Loading who has ${verb} it` : `Loading who hasn’t ${verb} it yet`}
      empty={{ icon: 'people', ...empty }}
    />
  );
}
