import type { Group, GroupMember } from '@beacon/core';
import { ActionButton, Avatar, Badge, Button, ListGroup, ListItem, ProgressCircle, SearchField, SegmentedControl, Text, useTheme } from '@beacon/ui-native';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useReducer, useRef, useState, type ReactElement } from 'react';
import { AccessibilityInfo, Alert, FlatList, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useActionSheet } from '@/components/ActionSheetHost';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { FeedList } from '@/components/FeedList';
import { GroupAvatar } from '@/components/GroupAvatar';
import { Icon } from '@/components/Icon';
import type { ApiError } from '@/lib/api';
import { SEARCH_DEBOUNCE_MS, normalizeQuery } from '@/lib/directory';
import { appEvents } from '@/lib/events';
import {
  groupMenuActions,
  memberActionLabel,
  memberActions,
  memberCountLabel,
  membershipAction,
  postingDescription,
  privacyDescription,
  privacyLabel,
  roleLabel,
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
import { failureDialog } from '@/lib/messages';
import { canLoadMoreItems, createListReducer, initialListState, type ListRequest, type ListState } from '@/lib/pagedList';
import { jobLine } from '@/lib/profile';
import { useApi, useSession } from '@/lib/session';
import { formatDate, parseTime } from '@/lib/time';
import { useFeed } from '@/lib/useFeed';

/** Readable column width on tablets, as in the other screens. */
const MAX_CONTENT_WIDTH = 520;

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

const membersReducer = createListReducer<GroupMember>((member) => member.user.id);

const announce = (message: string) => AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });

function showFailure(title: string, error: ApiError) {
  const dialog = failureDialog(title, error);
  if (dialog !== null) Alert.alert(dialog.title, dialog.message, undefined, { cancelable: true });
}

/** A group: header with join, ask or leave; Posts, About and Members. */
export default function GroupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { user: me } = useSession();
  const router = useRouter();
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const showSheet = useActionSheet();
  const [state, setState] = useState<GroupState>({ status: 'loading' });
  const [tab, setTab] = useState<Tab>('posts');
  const [busy, setBusy] = useState(false);
  const group = state.status === 'loaded' ? state.group : null;

  const loadGroup = useCallback(
    async (signal?: AbortSignal): Promise<Group | null> => {
      const result = await getGroup(api, id, signal);
      if (result.ok) {
        setState({ status: 'loaded', group: result.data });
        return result.data;
      }
      // A failed reload keeps the group on screen, unless it's gone (or now secret to the person).
      if (result.error.kind !== 'aborted') {
        const gone = result.error.kind === 'http' && result.error.status === 404;
        setState((current) => (current.status === 'loaded' && !gone ? current : { status: 'error', error: result.error }));
      }
      return null;
    },
    [api, id],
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
    setState({ status: 'loaded', group: next });
    appEvents.emit({ type: 'group-changed', group: next });
  };

  // Posts: pinned first. A closed group's posts are for members only; the server says so (403).
  const loadPosts = useCallback((cursor: string | null, signal: AbortSignal) => listGroupPosts(api, id, { cursor }, signal), [api, id]);
  const feed = useFeed({ scope: { kind: 'group', groupId: id }, load: loadPosts, pinnedSection: true, enabled: group !== null });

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

  if (group === null) {
    if (state.status === 'error') {
      const missing = state.error.kind === 'http' && state.error.status === 404;
      return (
        <ScrollView contentContainerStyle={{ padding: spacing[400], paddingBottom: insets.bottom + spacing[500] }} style={{ backgroundColor: colors.backgroundBase }}>
          {missing ? (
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
      showFailure(group.privacy === 'open' ? 'Couldn’t join the group' : 'Couldn’t ask to join', result.error);
      return;
    }
    changed(result.data.group);
    announce(result.data.group.viewerRole !== null ? `You’ve joined ${group.name}.` : 'Request sent. A group admin or moderator will answer it.');
    feed.reload();
  };

  const cancelRequest = async () => {
    setBusy(true);
    const result = await cancelJoinRequest(api, group.id);
    // Already answered or cancelled counts as done; the group says what's true now.
    if (!result.ok && !(result.error.kind === 'http' && result.error.status === 404)) {
      setBusy(false);
      showFailure('Couldn’t cancel your request', result.error);
      return;
    }
    const fresh = await loadGroup();
    setBusy(false);
    if (fresh !== null) appEvents.emit({ type: 'group-changed', group: fresh });
    announce('Request cancelled.');
  };

  const leave = async () => {
    if (me === null) return;
    const result = await removeMember(api, group.id, me.id);
    if (!result.ok) {
      showFailure('Couldn’t leave the group', result.error);
      return;
    }
    appEvents.emit({ type: 'group-left', groupId: group.id });
    announce(`You left ${group.name}.`);
    const fresh = await loadGroup();
    // A secret group disappears for people who leave it.
    if (fresh === null) router.back();
    else feed.reload();
  };

  const confirmLeave = () =>
    Alert.alert(
      `Leave ${group.name}?`,
      group.privacy === 'open'
        ? 'Its posts will leave your feed. You can join again at any time.'
        : group.privacy === 'closed'
          ? 'Its posts will leave your feed. To come back, you’ll need to ask to join.'
          : 'Its posts will leave your feed, and you won’t be able to find it. To come back, someone will need to add you.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Leave', style: 'destructive', onPress: leave },
      ],
      { cancelable: true },
    );

  const setArchived = async (archived: boolean) => {
    const result = archived ? await archiveGroup(api, group.id) : await unarchiveGroup(api, group.id);
    if (!result.ok) {
      showFailure(archived ? 'Couldn’t archive the group' : 'Couldn’t unarchive the group', result.error);
      return;
    }
    changed(result.data);
    announce(archived ? 'Group archived.' : 'Group unarchived.');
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
    edit: { label: 'Edit group', hint: 'Change its name, description, privacy and who can post', run: () => router.push({ pathname: '/groups/[id]/edit', params: { id: group.id } }) },
    archive: { label: 'Archive group', hint: 'Asks you to confirm first', run: confirmArchive },
    unarchive: { label: 'Unarchive group', hint: 'Lets people post and join again', run: () => setArchived(false) },
    leave: { label: 'Leave group', hint: 'Asks you to confirm first', destructive: true, run: confirmLeave },
  };

  const menu = groupMenuActions(group);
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
          showFailure(`Couldn’t change ${name}’s role`, result.error);
          return;
        }
        dispatchMembers({ type: 'replace', item: result.data });
        announce(`${name} is now ${action.role === 'admin' ? 'an admin' : action.role === 'moderator' ? 'a moderator' : 'a member'}.`);
        return;
      }
      case 'remove':
        Alert.alert(
          `Remove ${name} from ${group.name}?`,
          group.privacy === 'open' ? 'They can join again at any time.' : 'To come back, they’ll need to ask to join or be added again.',
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Remove',
              style: 'destructive',
              onPress: async () => {
                const result = await removeMember(api, group.id, member.user.id);
                if (!result.ok && !(result.error.kind === 'http' && result.error.status === 404)) {
                  showFailure(`Couldn’t remove ${name}`, result.error);
                  return;
                }
                dispatchMembers({ type: 'remove', key: member.user.id });
                announce(`${name} was removed from the group.`);
                loadGroup();
              },
            },
          ],
          { cancelable: true },
        );
        return;
    }
  };

  const openMember = (member: GroupMember) =>
    showSheet({
      title: member.user.displayName,
      message: roleLabel(member.role),
      actions: memberActions(group, member, me?.id ?? null).map((action) => ({
        key: action.kind === 'set-role' ? `role:${action.role}` : action.kind,
        label: memberActionLabel(action),
        destructive: action.kind === 'remove',
        accessibilityHint: action.kind === 'remove' ? 'Asks you to confirm first' : undefined,
        onPress: () => runMemberAction(member, action),
      })),
    });

  // Layout

  const membership = membershipAction(group);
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
          {group.viewerRole === 'admin' || group.viewerRole === 'moderator' ? <Badge>{`You’re ${group.viewerRole === 'admin' ? 'an admin' : 'a moderator'}`}</Badge> : null}
        </View>
      ) : null}
      {group.viewer.pendingRequest ? <Text tone="subdued">You’ve asked to join. A group admin or moderator will answer your request.</Text> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200] }}>
        <View style={{ flex: 1 }}>
          {membership === 'join' ? (
            <Button variant="accent" isPending={busy} onPress={join}>
              Join group
            </Button>
          ) : membership === 'request' ? (
            <Button variant="accent" isPending={busy} onPress={join}>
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
          ) : null}
        </View>
        {menu.length > 0 ? (
          <ActionButton label="More group actions" accessibilityHint="Opens a list of actions" onPress={openMenu}>
            <Icon name="more" color={colors.neutralContent} />
          </ActionButton>
        ) : null}
      </View>
      <SegmentedControl label="Show" options={TABS} value={tab} onChange={setTab} />
    </View>
  );

  const column = { flex: 1, width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center' } as const;

  return (
    <View style={{ flex: 1, backgroundColor: colors.backgroundBase }}>
      <Stack.Screen options={{ title: group.name }} />
      {tab === 'posts' ? (
        <View style={{ flex: 1, paddingHorizontal: spacing[400] }}>
          <FeedList
            feed={feed}
            showGroup={false}
            header={header}
            bottomInset
            loadingLabel="Loading posts"
            empty={{
              icon: 'compose',
              title: 'No posts yet',
              description: group.viewer.canPost ? 'Start the conversation: write the first post.' : 'Posts in this group will appear here.',
            }}
            renderError={(error) =>
              error.kind === 'http' && error.status === 403 ? (
                <View style={{ minHeight: 240 }}>
                  <EmptyState
                    icon="lock"
                    title="Only members can read these posts"
                    description={
                      group.viewer.pendingRequest
                        ? 'You’ll see them once your request to join is accepted.'
                        : group.viewer.canRequest
                          ? 'Ask to join to read and write posts here.'
                          : 'Members of this group can read its posts.'
                    }
                  />
                </View>
              ) : null
            }
          />
        </View>
      ) : tab === 'about' ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: spacing[400], paddingBottom: insets.bottom + spacing[500] }}>
          <View style={column}>
            {header}
            <AboutGroup group={group} />
          </View>
        </ScrollView>
      ) : (
        <View style={{ flex: 1, paddingHorizontal: spacing[400] }}>
          <MembersList
            header={
              <View>
                {header}
                <View style={{ gap: spacing[300], paddingBottom: spacing[200] }}>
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
              </View>
            }
            members={members}
            onRefresh={() => {
              runMembers('refresh', members.query, null);
              loadGroup();
            }}
            onLoadMore={() => {
              if (canLoadMoreItems(members)) runMembers('load-more', members.query, members.nextCursor);
            }}
            onRetry={() => (members.request === 'load-more' ? runMembers('load-more', members.query, members.nextCursor) : runMembers('search', members.query, null))}
            onPressMember={openMember}
          />
        </View>
      )}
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

interface MembersListProps {
  header: ReactElement;
  members: ListState<GroupMember>;
  onRefresh: () => void;
  onLoadMore: () => void;
  onRetry: () => void;
  onPressMember: (member: GroupMember) => void;
}

function MembersList({ header, members, onRefresh, onLoadMore, onRetry, onPressMember }: MembersListProps) {
  const { spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const searching = members.request === 'search' && members.status === 'loading';
  const failed = members.status === 'error' && members.error !== null;
  const empty = searching ? (
    <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
      <ProgressCircle label="Loading members" />
    </View>
  ) : failed && members.items.length === 0 && members.error !== null ? (
    <ErrorNotice error={members.error} onRetry={onRetry} />
  ) : members.status === 'done' ? (
    <View style={{ paddingVertical: spacing[600], gap: spacing[100], alignItems: 'center' }}>
      <Text variant="headingXs" style={{ textAlign: 'center' }}>
        {members.query !== '' ? `No members match ‘${members.query}’` : 'No members to show'}
      </Text>
    </View>
  ) : undefined;
  const footer =
    members.status === 'loading' && members.request === 'load-more' ? (
      <View style={{ paddingVertical: spacing[400], alignItems: 'center' }}>
        <ProgressCircle label="Loading more members" />
      </View>
    ) : failed && members.items.length > 0 && members.error !== null ? (
      <ErrorNotice error={members.error} onRetry={onRetry} style={{ marginTop: spacing[300] }} />
    ) : undefined;
  return (
    <FlatList<GroupMember>
      data={members.items}
      keyExtractor={(member) => member.user.id}
      renderItem={({ item }) => <MemberRow member={item} onPress={() => onPressMember(item)} />}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ListFooterComponent={footer}
      onEndReached={onLoadMore}
      onEndReachedThreshold={0.5}
      refreshing={members.request === 'refresh' && members.status === 'loading'}
      onRefresh={onRefresh}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: insets.bottom + spacing[500], width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center' }}
    />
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
      leading={<Avatar name={member.user.displayName} size={44} />}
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
