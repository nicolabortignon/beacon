import type { Group, GroupMember } from '@beacon/core';
import { ActionButton, Badge, Button, InlineAlert, ListGroup, ListItem, MAX_CONTENT_WIDTH, ProgressCircle, SearchField, SegmentedControl, Text, useShowToast, useTheme } from '@beacon/ui-native';
import { Stack, useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactElement } from 'react';
import { Alert, FlatList, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useActionSheet } from '@/components/ActionSheetHost';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { FeedRowView, NewPostsOverlay, feedEmpty, feedFooter, feedRefreshing, feedRowPost } from '@/components/FeedList';
import { GroupAvatar } from '@/components/GroupAvatar';
import { Icon } from '@/components/Icon';
import { PersonAvatar } from '@/components/PersonAvatar';
import { usePostMenu } from '@/components/PostCard';
import { isProblem, type ApiError, type ApiResult } from '@/lib/api';
import { SEARCH_DEBOUNCE_MS, normalizeQuery } from '@/lib/directory';
import { usePostViewability } from '@/lib/engagement/useViewReporting';
import { appEvents } from '@/lib/events';
import type { FeedRow } from '@/lib/feed';
import {
  LOCKED_POSTS_TITLE,
  groupMenuActions,
  joinConfirmation,
  joinFailureTitle,
  leaveGroupMessage,
  lockedPostsMessage,
  memberActionLabel,
  memberActions,
  memberCountLabel,
  membershipAction,
  outsiderNotice,
  pendingRequestNote,
  postingDescription,
  postsAccess,
  postsNeedReload,
  privacyDescription,
  privacyLabel,
  removeMemberMessage,
  roleLabel,
  roleWithArticle,
  type GroupMenuAction,
  type MemberAction,
} from '@/lib/groups';
import {
  archiveGroup,
  cancelJoinRequest,
  changeMemberRole,
  getGroup,
  joinGroup,
  listGroupPosts,
  listJoinRequests,
  listMembers,
  removeMember,
  unarchiveGroup,
} from '@/lib/groupsApi';
import { canLoadMoreItems, createListReducer, initialListState, type ListRequest } from '@/lib/pagedList';
import { jobLine } from '@/lib/profile';
import { useLiveSignal } from '@/lib/live/context';
import { useApi, useSession } from '@/lib/session';
import { formatDate, parseTime } from '@/lib/time';
import { useShowFailure } from '@/lib/toast';
import { useFeed } from '@/lib/useFeed';
import { useNow } from '@/lib/useNow';


type Tab = 'posts' | 'about' | 'members';

const TABS = [
  { value: 'posts', label: 'Posts' },
  { value: 'about', label: 'About' },
  { value: 'members', label: 'Members' },
] as const;

type GroupState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly group: Group }
  | { readonly status: 'error'; readonly error: ApiError };

/** The rows of the one list behind all three tabs. */
type TabRow =
  | { readonly kind: 'feed'; readonly key: string; readonly row: FeedRow }
  | { readonly kind: 'about'; readonly key: string }
  | { readonly kind: 'member'; readonly key: string; readonly member: GroupMember };

const membersReducer = createListReducer<GroupMember>((member) => member.user.id);

/** The post in a row of the Posts tab, for reporting which posts the person has seen. */
const tabRowPost = (row: TabRow) => (row.kind === 'feed' ? feedRowPost(row.row) : null);

/** Beacon's own "not found": the group is gone, or secret to the person. A proxy's 404 isn't. */
const isNotFound = (error: ApiError) => isProblem(error, 'not_found');

/**
 * A group: header with join, ask or leave; Posts, About and Members. An organisation owner or admin
 * reads closed and secret groups they're not in, with a note saying joining is what lets them take
 * part, and confirms joining a secret group, whose members are told (Peacock).
 */
export default function GroupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { user: me, refresh: checkSession } = useSession();
  const router = useRouter();
  const navigation = useNavigation();
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const now = useNow();
  const showSheet = useActionSheet();
  const showToast = useShowToast();
  const showFailure = useShowFailure();
  const openPostMenu = usePostMenu();
  const reportViews = usePostViewability(tabRowPost);
  const list = useRef<FlatList<TabRow>>(null);
  const [state, setState] = useState<GroupState>({ status: 'loading' });
  const [tab, setTab] = useState<Tab>('posts');
  const [busy, setBusy] = useState(false);
  const [refreshingGroup, setRefreshingGroup] = useState(false);
  const group = state.status === 'loaded' ? state.group : null;

  // Joined, approved, removed or given another role (here or elsewhere): the posts load again, once,
  // so "You need to be a member to read these posts" goes after an approval and post actions stay current.
  // When the feed itself found out (a check answered forbidden), it has already started again.
  const lastAccess = useRef<string | null>(null);
  const reloadPosts = useRef<() => void>(() => undefined);
  const showGroup = useCallback((next: Group, feedIsCurrent = false) => {
    setState({ status: 'loaded', group: next });
    const reload = postsNeedReload(lastAccess.current, next, feedIsCurrent);
    lastAccess.current = postsAccess(next);
    if (reload) reloadPosts.current();
  }, []);

  const loadGroup = useCallback(
    async (signal?: AbortSignal, feedIsCurrent = false): Promise<ApiResult<Group>> => {
      const result = await getGroup(api, id, signal);
      if (result.ok) showGroup(result.data, feedIsCurrent);
      // A failed reload keeps the group on screen, unless it's gone (or now secret to the person).
      else if (result.error.kind !== 'aborted') {
        const { error } = result;
        setState((current) => (current.status === 'loaded' && !isNotFound(error) ? current : { status: 'error', error }));
      }
      return result;
    },
    [api, id, showGroup],
  );

  // Loaded on every visit, so counts and flags are fresh after editing, requests or adding people.
  useFocusEffect(
    useCallback(() => {
      const controller = new AbortController();
      loadGroup(controller.signal);
      return () => controller.abort();
    }, [loadGroup]),
  );

  const changed = (next: Group) => {
    showGroup(next);
    appEvents.emit({ type: 'group-changed', group: next });
  };

  // Posts: pinned first. A closed group's posts are for its members and the organisation's owners
  // and admins; the server refuses everyone else (403).
  const loadPosts = useCallback((cursor: string | null, signal: AbortSignal) => listGroupPosts(api, id, { cursor }, signal), [api, id]);
  // A check found the posts can no longer be read (removed, or the group closed): the header too.
  const lostAccess = useCallback(() => {
    loadGroup(undefined, true);
  }, [loadGroup]);
  const feed = useFeed({ scope: { kind: 'group', groupId: id }, load: loadPosts, pinnedSection: true, enabled: group !== null, onUnreadable: lostAccess });
  useEffect(() => {
    reloadPosts.current = feed.reload;
  }, [feed.reload]);

  // Members: loaded when the tab is first opened, searched as the person types.
  const [members, dispatchMembers] = useReducer(membersReducer, undefined, () => initialListState<GroupMember>());
  const [memberText, setMemberText] = useState('');
  const memberQuery = normalizeQuery(memberText);
  const memberRequests = useRef(0);
  const membersInFlight = useRef<AbortController | null>(null);
  const runMembers = useCallback(
    async (request: ListRequest, search: string, cursor: string | null) => {
      membersInFlight.current?.abort();
      const controller = new AbortController();
      membersInFlight.current = controller;
      const requestId = ++memberRequests.current;
      dispatchMembers({ type: 'start', request, query: search, requestId });
      const result = await listMembers(api, id, { q: search, cursor }, controller.signal);
      if (result.ok) dispatchMembers({ type: 'page', requestId, page: result.data });
      else if (result.error.kind !== 'aborted') dispatchMembers({ type: 'failed', requestId, error: result.error });
    },
    [api, id],
  );
  useEffect(() => () => membersInFlight.current?.abort(), []);
  const membersLoaded = members.requestId !== 0;
  useEffect(() => {
    if (tab !== 'members' || group === null || (membersLoaded && members.query === memberQuery)) return;
    const timer = setTimeout(() => runMembers('search', memberQuery, null), memberQuery === '' ? 0 : SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [tab, group, memberQuery, members.query, membersLoaded, runMembers]);

  // Members change elsewhere (people added, requests approved) and here (joining, leaving, roles):
  // a list already loaded is fetched again on each return to the screen and after those changes.
  const loadedMembers = useRef<{ readonly query: string } | null>(null);
  useEffect(() => {
    loadedMembers.current = membersLoaded ? { query: members.query } : null;
  }, [membersLoaded, members.query]);
  const refreshMembers = useCallback(() => {
    const loaded = loadedMembers.current;
    if (loaded !== null) runMembers('refresh', loaded.query, null);
  }, [runMembers]);
  const membersFocusedBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (membersFocusedBefore.current) refreshMembers();
      membersFocusedBefore.current = true;
    }, [refreshMembers]),
  );

  // Leaving, and telling the person's own row apart, need to know who they are. After a cold start
  // offline the session may not have been confirmed yet: ask again on each visit until it is.
  const viewerKnown = me !== null;
  useFocusEffect(
    useCallback(() => {
      if (!viewerKnown) checkSession();
    }, [viewerKnown, checkSession]),
  );

  // The reader's membership here changed elsewhere (added, removed, approved, another role), as the
  // realtime stream says: the group loads again, and its posts with it if their access changed. After
  // `resync`, the group loads again; its posts look for themselves.
  useLiveSignal((signal) => {
    if (signal.type === 'membership-changed' && signal.groupId === id) {
      loadGroup();
      refreshMembers();
    } else if (signal.type === 'resync') loadGroup();
  });

  // Pending requests, counted for admins and moderators.
  const canManage = group?.viewer.canManageMembers === true;
  const [requestCount, setRequestCount] = useState<number | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!canManage) return;
      const controller = new AbortController();
      listJoinRequests(api, id, controller.signal).then((result) => {
        if (result.ok) setRequestCount(result.data.items.length);
      });
      return () => controller.abort();
    }, [api, id, canManage]),
  );

  // Stable between renders, so the header and the list's rows aren't redone for unrelated changes.
  const screenOptions = useMemo(() => ({ title: group?.name ?? '' }), [group?.name]);
  const listExtraData = useMemo(() => ({ now, group, me, focusPostId: feed.focusPostId }), [now, group, me, feed.focusPostId]);

  if (group === null) {
    if (state.status === 'error') {
      return (
        <ScrollView contentContainerStyle={{ padding: spacing[400], paddingBottom: insets.bottom + spacing[500] }} style={{ backgroundColor: colors.backgroundBase }}>
          {isNotFound(state.error) ? (
            <View style={{ minHeight: 320 }}>
              <EmptyState icon="groups" title="This group isn’t available" description="It may have been deleted, or you may no longer have access to it." />
            </View>
          ) : (
            <ErrorNotice error={state.error} onRetry={() => loadGroup()} />
          )}
        </ScrollView>
      );
    }
    return (
      <View style={{ flex: 1, backgroundColor: colors.backgroundBase, alignItems: 'center', paddingTop: spacing[600] }}>
        <ProgressCircle label="Loading the group" />
      </View>
    );
  }

  // Membership

  const join = async () => {
    setBusy(true);
    const result = await joinGroup(api, group.id);
    setBusy(false);
    if (!result.ok) {
      showFailure(joinFailureTitle(group), result.error, join);
      // Gone, or no longer theirs to see (an owner or admin demoted meanwhile, in a secret group).
      if (isNotFound(result.error)) loadGroup();
      return;
    }
    // The posts load again once the new role shows (postsAccess).
    changed(result.data.group);
    refreshMembers();
    showToast('positive', result.data.group.viewerRole !== null ? `You joined ${group.name}.` : `Request sent. An admin or moderator of ${group.name} will review it.`);
  };

  // Joining a secret group tells its members and is audited, so it's confirmed first; every other
  // join goes straight ahead.
  const confirmation = joinConfirmation(group);
  const requestJoin = () => {
    if (confirmation === null) {
      join();
      return;
    }
    Alert.alert(
      confirmation.title,
      confirmation.message,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: confirmation.confirm, onPress: join },
      ],
      { cancelable: true },
    );
  };

  const cancelRequest = async () => {
    setBusy(true);
    const result = await cancelJoinRequest(api, group.id);
    // Already answered or cancelled counts as done; the group says what's true now.
    if (!result.ok && !isNotFound(result.error)) {
      setBusy(false);
      showFailure('The request wasn’t cancelled', result.error, cancelRequest);
      return;
    }
    const fresh = await loadGroup();
    setBusy(false);
    if (fresh.ok) appEvents.emit({ type: 'group-changed', group: fresh.data });
    showToast('positive', 'Request cancelled.');
  };

  const leave = async () => {
    if (me === null) {
      // Not offered until the person is known; said, rather than ignored, if it ever is.
      showToast('negative', 'You didn’t leave the group. Beacon hasn’t confirmed your account yet. Check your connection, then try again.');
      checkSession();
      return;
    }
    const result = await removeMember(api, group.id, me.id);
    if (!result.ok) {
      showFailure('You didn’t leave the group', result.error, leave);
      return;
    }
    // Home and hashtag feeds drop the group's posts. This screen's posts load again once the
    // reloaded group shows the person's new role (they may now be for members only).
    appEvents.emit({ type: 'group-left', groupId: group.id });
    showToast('positive', `You left ${group.name}.`);
    refreshMembers();
    const fresh = await loadGroup();
    // A secret group disappears for people who leave it, unless they're the organisation's owners
    // and admins, who keep reading it. Any other failure keeps the screen.
    if (!fresh.ok && isNotFound(fresh.error) && navigation.isFocused()) router.back();
  };

  const confirmLeave = () =>
    Alert.alert(
      `Leave ${group.name}?`,
      leaveGroupMessage(group.privacy, me?.orgRole),
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Leave', style: 'destructive', onPress: leave },
      ],
      { cancelable: true },
    );

  const setArchived = async (archived: boolean) => {
    const result = archived ? await archiveGroup(api, group.id) : await unarchiveGroup(api, group.id);
    if (!result.ok) {
      showFailure(archived ? 'The group wasn’t archived' : 'The group wasn’t unarchived', result.error, () => setArchived(archived));
      return;
    }
    changed(result.data);
    showToast('positive', `${group.name} ${archived ? 'archived' : 'unarchived'}.`);
  };

  const confirmArchive = () =>
    Alert.alert(
      `Archive ${group.name}?`,
      'Its posts stay readable, but nobody can post, join or ask to join until it’s unarchived.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Archive', style: 'destructive', onPress: () => setArchived(true) },
      ],
      { cancelable: true },
    );

  const GROUP_ACTIONS: Readonly<Record<GroupMenuAction, { label: string; hint: string; destructive?: boolean; run: () => void }>> = {
    'cancel-request': { label: 'Cancel request', hint: 'Withdraws your request to join', run: cancelRequest },
    edit: { label: 'Edit group', hint: 'Change its name, description, privacy and who can post', run: () => router.push({ pathname: '/groups/[id]/edit', params: { id: group.id } }) },
    archive: { label: 'Archive group', hint: 'Asks you to confirm first', run: confirmArchive },
    unarchive: { label: 'Unarchive group', hint: 'Lets people post and join again', run: () => setArchived(false) },
    leave: { label: 'Leave group', hint: 'Asks you to confirm first', destructive: true, run: confirmLeave },
  };

  const menu = groupMenuActions(group, viewerKnown);
  const openMenu = () =>
    showSheet({
      title: group.name,
      actions: menu.map((action) => ({
        key: action,
        label: GROUP_ACTIONS[action].label,
        accessibilityHint: GROUP_ACTIONS[action].hint,
        destructive: GROUP_ACTIONS[action].destructive,
        onPress: GROUP_ACTIONS[action].run,
      })),
    });

  // Members

  const runMemberAction = async (member: GroupMember, action: MemberAction) => {
    const name = member.user.displayName;
    switch (action.kind) {
      case 'profile':
        router.push({ pathname: '/people/[id]', params: { id: member.user.id } });
        return;
      case 'set-role': {
        const result = await changeMemberRole(api, group.id, member.user.id, action.role);
        if (!result.ok) {
          showFailure('The role wasn’t changed', result.error, () => runMemberAction(member, action));
          return;
        }
        dispatchMembers({ type: 'replace', item: result.data });
        showToast('positive', `${name} is now ${roleWithArticle(action.role)}.`);
        return;
      }
      case 'step-down': {
        // The server refuses it for the group's last admin (last_admin), and says why.
        const result = await changeMemberRole(api, group.id, member.user.id, action.role);
        if (!result.ok) {
          showFailure('The role wasn’t changed', result.error, () => runMemberAction(member, action));
          return;
        }
        dispatchMembers({ type: 'replace', item: result.data });
        showToast('positive', `You’re now ${roleWithArticle(action.role)}.`);
        // What the person may do here has changed.
        loadGroup();
        return;
      }
      case 'leave':
        confirmLeave();
        return;
      case 'remove': {
        const removeFromGroup = async () => {
          const result = await removeMember(api, group.id, member.user.id);
          if (!result.ok && !isNotFound(result.error)) {
            showFailure(`${name} wasn’t removed`, result.error, removeFromGroup);
            return;
          }
          dispatchMembers({ type: 'remove', key: member.user.id });
          showToast('positive', `${name} removed from ${group.name}.`);
          loadGroup();
        };
        Alert.alert(
          `Remove ${name} from ${group.name}?`,
          removeMemberMessage(group.privacy),
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Remove', style: 'destructive', onPress: removeFromGroup },
          ],
          { cancelable: true },
        );
        return;
      }
    }
  };

  const openMember = (member: GroupMember) =>
    showSheet({
      title: member.user.displayName,
      message: roleLabel(member.role),
      actions: memberActions(group, member, me?.id ?? null).map((action) => ({
        key: action.kind === 'set-role' || action.kind === 'step-down' ? `role:${action.role}` : action.kind,
        label: memberActionLabel(action),
        destructive: action.kind === 'remove' || action.kind === 'leave',
        accessibilityHint: action.kind === 'remove' || action.kind === 'leave' ? 'Asks you to confirm first' : undefined,
        onPress: () => runMemberAction(member, action),
      })),
    });

  // Layout: one list for every tab, so the header and its tabs stay in place, and keep screen
  // reader focus, when the person switches tabs. Tab-specific tools come after the tabs.

  const membership = membershipAction(group);
  const requestNote = pendingRequestNote(group);
  // An owner or admin reading a closed or secret group they're not in. While the server refuses the
  // posts (one from before Peacock), the refused posts say what to do instead.
  const postsRefused = feed.state.error !== null && isProblem(feed.state.error, 'forbidden');
  const notice = outsiderNotice(group, me?.orgRole, postsRefused);
  // The note offers Join group itself, in place of the header's button.
  const joinInNotice = notice !== null && notice.join && membership === 'join';
  const joinHint = confirmation !== null ? 'Asks you to confirm first' : undefined;
  const primaryAction =
    membership === 'join' ? (
      joinInNotice ? null : (
        <Button variant="accent" isPending={busy} onPress={requestJoin} accessibilityHint={joinHint}>
          Join group
        </Button>
      )
    ) : membership === 'request' ? (
      <Button variant="accent" isPending={busy} onPress={requestJoin}>
        Ask to join
      </Button>
    ) : membership === 'cancel-request' ? (
      <Button variant="secondary" fillStyle="outline" isPending={busy} onPress={cancelRequest}>
        Cancel request
      </Button>
    ) : group.viewer.canPost ? (
      <Button variant="accent" onPress={() => router.push({ pathname: '/compose', params: { groupId: group.id } })}>
        Write a post
      </Button>
    ) : null;
  const header = (
    <View style={{ gap: spacing[300], paddingTop: spacing[200], paddingBottom: spacing[300] }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[300] }}>
        <GroupAvatar name={group.name} size={64} />
        <View style={{ flex: 1, gap: spacing[75] }}>
          <Text variant="headingSm">{group.name}</Text>
          <Text variant="meta">{`${privacyLabel(group.privacy)} group · ${memberCountLabel(group.memberCount)}`}</Text>
        </View>
      </View>
      {group.archivedAt !== null || group.isCompany || group.viewerRole !== null ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[100] }}>
          {group.isCompany ? <Badge variant="informative">Company-wide</Badge> : null}
          {group.archivedAt !== null ? <Badge variant="notice">Archived</Badge> : null}
          {group.viewerRole === 'admin' || group.viewerRole === 'moderator' ? <Badge>{`You’re ${roleWithArticle(group.viewerRole)}`}</Badge> : null}
        </View>
      ) : null}
      {requestNote !== null ? <Text tone="subdued">{requestNote}</Text> : null}
      {notice !== null ? (
        // Part of the page, read in order: not announced when it appears.
        <InlineAlert
          variant="neutral"
          title={notice.title}
          announce={false}
          action={
            joinInNotice ? (
              <Button variant="accent" isPending={busy} onPress={requestJoin} accessibilityHint={joinHint}>
                Join group
              </Button>
            ) : undefined
          }
        >
          {notice.message}
        </InlineAlert>
      ) : null}
      {primaryAction !== null || menu.length > 0 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200] }}>
          <View style={{ flex: 1 }}>{primaryAction}</View>
          {menu.length > 0 ? (
            <ActionButton label="More group actions" accessibilityHint="Opens a list of actions" onPress={openMenu}>
              <Icon name="more" color={colors.neutralContent} />
            </ActionButton>
          ) : null}
        </View>
      ) : null}
      <SegmentedControl label="Show" options={TABS} value={tab} onChange={setTab} />
      {tab === 'members' ? (
        <View style={{ gap: spacing[300] }}>
          {canManage ? (
            <ListGroup>
              <ListItem
                title="Join requests"
                leading={<Icon name="mail" color={colors.neutralContent} />}
                trailing={requestCount !== null && requestCount > 0 ? <Badge variant="informative">{String(requestCount)}</Badge> : undefined}
                accessibilityLabel={requestCount === null ? 'Join requests' : `Join requests, ${requestCount === 0 ? 'none waiting' : `${requestCount} waiting`}`}
                accessibilityHint="Shows people asking to join"
                chevron
                onPress={() => router.push({ pathname: '/groups/[id]/requests', params: { id: group.id } })}
              />
              <ListItem
                title="Add people"
                leading={<Icon name="plus" color={colors.neutralContent} />}
                accessibilityHint="Choose people to add to the group"
                chevron
                onPress={() => router.push({ pathname: '/groups/[id]/add-members', params: { id: group.id } })}
              />
            </ListGroup>
          ) : null}
          <SearchField label="Search members" value={memberText} onChangeText={setMemberText} autoCapitalize="none" autoComplete="off" />
        </View>
      ) : null}
    </View>
  );

  const rows: TabRow[] =
    tab === 'posts'
      ? feed.rows.map((row) => ({ kind: 'feed', key: row.key, row }))
      : tab === 'about'
        ? [{ kind: 'about', key: 'about' }]
        : members.items.map((member) => ({ kind: 'member', key: `member:${member.user.id}`, member }));

  const membersFailed = members.status === 'error' && members.error !== null;
  const retryMembers = () => (members.request === 'load-more' ? runMembers('load-more', members.query, members.nextCursor) : runMembers('search', members.query, null));

  const membersEmpty = (): ReactElement | undefined => {
    if (members.request === 'search' && members.status === 'loading') {
      return (
        <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
          <ProgressCircle label="Loading members" />
        </View>
      );
    }
    if (membersFailed && members.items.length === 0 && members.error !== null) return <ErrorNotice error={members.error} onRetry={retryMembers} />;
    if (members.status !== 'done') return undefined;
    return (
      <Text variant="headingXs" style={{ textAlign: 'center', paddingVertical: spacing[600] }}>
        {members.query !== '' ? `No members match ‘${members.query}’` : 'No members to show'}
      </Text>
    );
  };

  const membersFooter = (): ReactElement | undefined => {
    if (members.status === 'loading' && members.request === 'load-more') {
      return (
        <View style={{ paddingVertical: spacing[400], alignItems: 'center' }}>
          <ProgressCircle label="Loading more members" />
        </View>
      );
    }
    if (membersFailed && members.items.length > 0 && members.error !== null) {
      return <ErrorNotice error={members.error} onRetry={retryMembers} style={{ marginTop: spacing[300] }} />;
    }
    return undefined;
  };

  const postsEmpty = () =>
    feedEmpty(feed, {
      spacing,
      loadingLabel: 'Loading posts',
      empty: {
        icon: 'compose',
        title: 'No posts yet',
        description: group.viewer.canPost ? 'Start the conversation: write the first post.' : 'Posts in this group will appear here.',
      },
      renderError: (error) =>
        isProblem(error, 'forbidden') ? (
          <View style={{ minHeight: 240 }}>
            <EmptyState icon="lock" title={LOCKED_POSTS_TITLE} description={lockedPostsMessage(group)} />
          </View>
        ) : null,
    });

  const listEmpty = tab === 'posts' ? postsEmpty() : tab === 'members' ? membersEmpty() : undefined;
  const listFooter = tab === 'posts' ? feedFooter(feed, spacing) : tab === 'members' ? membersFooter() : undefined;

  const refreshing =
    tab === 'posts' ? feedRefreshing(feed) : tab === 'members' ? members.request === 'refresh' && members.status === 'loading' : refreshingGroup;

  const refresh = async () => {
    if (tab === 'posts') feed.reload();
    if (tab === 'members') runMembers('refresh', members.query, null);
    setRefreshingGroup(tab === 'about');
    await loadGroup();
    setRefreshingGroup(false);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.backgroundBase }}>
      <Stack.Screen options={screenOptions} />
      <FlatList<TabRow>
        ref={list}
        data={rows}
        extraData={listExtraData}
        keyExtractor={(row) => row.key}
        renderItem={({ item }) =>
          item.kind === 'feed' ? (
            <FeedRowView
              row={item.row}
              showGroup={false}
              now={now}
              onPressMore={openPostMenu}
              takeFocus={item.row.kind === 'post' && item.row.post.id === feed.focusPostId}
              onTookFocus={feed.tookFocus}
            />
          ) : item.kind === 'about' ? (
            <AboutGroup group={group} />
          ) : (
            <MemberRow member={item.member} onPress={() => openMember(item.member)} />
          )
        }
        ListHeaderComponent={header}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={listFooter}
        onEndReached={() => {
          if (tab === 'posts') feed.loadMore();
          else if (tab === 'members' && canLoadMoreItems(members)) runMembers('load-more', members.query, members.nextCursor);
        }}
        onEndReachedThreshold={0.5}
        refreshing={refreshing}
        onRefresh={refresh}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        viewabilityConfigCallbackPairs={reportViews}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: spacing[400],
          paddingBottom: insets.bottom + spacing[500],
          width: '100%',
          maxWidth: MAX_CONTENT_WIDTH + 2 * spacing[400],
          alignSelf: 'center',
        }}
      />
      {tab === 'posts' ? <NewPostsOverlay feed={feed} onShow={() => list.current?.scrollToOffset({ offset: 0, animated: true })} /> : null}
    </View>
  );
}

function AboutGroup({ group }: { group: Group }) {
  const { spacing } = useTheme();
  const created = parseTime(group.createdAt);
  const archived = parseTime(group.archivedAt);
  const section = (title: string, body: string) => (
    <View style={{ gap: spacing[100] }}>
      <Text variant="titleSm" accessibilityRole="header">
        {title}
      </Text>
      <Text>{body}</Text>
    </View>
  );
  return (
    <View style={{ gap: spacing[500] }}>
      {group.description.trim() !== '' ? section('Description', group.description.trim()) : null}
      {section(`${privacyLabel(group.privacy)} group`, privacyDescription(group.privacy))}
      {section('Posting', postingDescription(group.posting))}
      {group.isCompany ? section('Company-wide', 'Everyone in your organisation belongs to this group. Its admins are the organisation’s owners and admins.') : null}
      {archived !== null ? section('Archived', `Archived on ${formatDate(archived)}. Its posts can still be read, but nobody can post, join or ask to join.`) : null}
      {created !== null ? <Text variant="meta">{`Created ${formatDate(created)}`}</Text> : null}
    </View>
  );
}

function MemberRow({ member, onPress }: { member: GroupMember; onPress: () => void }) {
  const role = member.role === 'member' ? null : roleLabel(member.role);
  const job = jobLine(member.user);
  return (
    <ListItem
      title={member.user.displayName}
      strong
      description={job}
      leading={<PersonAvatar person={member.user} size={44} />}
      trailing={
        role !== null ? (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Badge>{role}</Badge>
          </View>
        ) : undefined
      }
      accessibilityLabel={[member.user.displayName, role, job].filter((part) => part !== null && part !== '').join(', ')}
      accessibilityHint="Opens actions for this member"
      onPress={onPress}
    />
  );
}
