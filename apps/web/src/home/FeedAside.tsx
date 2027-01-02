/**
 * The side column beside the feeds, from 1280px (Hadar, docs/plans/2027-01-02-hadar-full-width.md):
 * Home, Saved and a hashtag's feed share it, so it's in the same place on each. Three panels, in
 * this order: the latest announcements, the reader's groups, and their latest chats.
 *
 * A second place, never the only one: everything here is also in Admin › Announcements, the
 * Groups tab and the Chat tab, so the pages pass it with `narrowAside="hide"` and below 1280px it
 * isn't rendered and asks the server for nothing.
 *
 * S2 throughout, with no look of its own: each panel is a `PageSection` (a section with a level-2
 * heading, no landmark: the page's side column is the one region) around a quiet S2 `ListView` of
 * link rows. Each loads and fails on its own (`loadingState`, an `InlineAlert` with "Try again",
 * playbook §4.2). Nothing here is a live region: the pinned announcements' strip above the feed
 * speaks for announcements, and this panel leaves out those it holds.
 */
import type {Announcement, GroupSummary} from '@beacon/core';
import {
  Button,
  Content,
  Heading,
  InlineAlert,
  Link,
  ListView,
  ListViewContext,
  ListViewItem,
  Text
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery, useQuery} from '@tanstack/react-query';
import {PageSection} from '../app/PageLayout';
import {conversationItem} from '../chat/conversationItem';
import {PRIVACY_LABELS, PrivacyIcon} from '../groups/privacy';
import {latestAnnouncementsQuery, pendingAnnouncementsQuery} from '../lib/announcements';
import {CHAT_REFRESH_MS, conversationsQuery, listedConversations} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {formatRelativeTime, plural} from '../lib/format';
import {myGroupsQuery} from '../lib/groups';
import {groupHref, postHref} from '../lib/links';
import {useCurrentUser} from '../lib/session';
import {useLivePollInterval} from '../live';
import {ConversationList} from '../ui/chat';
import {useNow} from '../ui/useNow';

/** The side column's name, a region landmark, on every page that has it. */
export const FEED_ASIDE_LABEL = 'Announcements, groups and chats';

const ANNOUNCEMENTS_SHOWN = 3;
const GROUPS_SHOWN = 6;
const CHATS_SHOWN = 5;

// Every list in the column is quiet (no border or fill: the panels sit on the page) and wraps
// long names rather than cutting them. Given through S2's own context, so the chat list, which
// is shared with the Chat page, takes it too.
const QUIET_LISTS = {isQuiet: true, overflowMode: 'wrap'} as const;

const note = style({font: 'body', color: 'body', margin: 0});

/**
 * The panels beside a feed. Render it as a page's `aside`, with `FEED_ASIDE_LABEL`. On Home,
 * `besidePinnedAnnouncements`: the announcements waiting for the reader are pinned above its feed,
 * so this column leaves them out. Saved and hashtags pin nothing, so there it lists them.
 */
export function FeedAside({
  besidePinnedAnnouncements = false
}: {
  besidePinnedAnnouncements?: boolean;
}) {
  return (
    <ListViewContext.Provider value={QUIET_LISTS}>
      <AnnouncementsPanel leavesOutPinned={besidePinnedAnnouncements} />
      <GroupsPanel />
      <ChatsPanel />
    </ListViewContext.Provider>
  );
}

/** What failed, why, and "Try again", in place of a panel's list. */
function PanelError({heading, error, retry}: {heading: string; error: Error; retry: () => void}) {
  return (
    <InlineAlert variant="negative">
      <Heading>{heading}</Heading>
      <Content>
        {errorMessage(error)}{' '}
        <Button variant="secondary" onPress={retry}>
          Try again
        </Button>
      </Content>
    </InlineAlert>
  );
}

/** Who published it and when: announcements are all in the company group, so its name says nothing. */
function announcementLine(announcement: Announcement, now: number): string {
  return [
    announcement.author.displayName,
    formatRelativeTime(announcement.publishedAt, now),
    announcement.endedAt ? 'Ended' : null
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The latest announcements the reader can see, live or ended, with `leavesOutPinned` leaving out
 * those pinned for them above the feed. Each opens its post, as the pinned ones do: the
 * announcement's report page is for its author and the organisation's owners and admins. Not there
 * when there are none left.
 */
function AnnouncementsPanel({leavesOutPinned}: {leavesOutPinned: boolean}) {
  const latest = useQuery(latestAnnouncementsQuery);
  // Only to leave them out: the strip above the feed keeps them checked, and live events refresh
  // them (live/routing.ts), so this doesn't poll as well.
  const pending = useQuery({
    ...pendingAnnouncementsQuery,
    refetchInterval: false,
    enabled: leavesOutPinned
  });
  const now = useNow();

  if (latest.isError && latest.data === undefined) {
    return (
      <PageSection heading="Announcements">
        <PanelError
          heading="Announcements couldn’t be loaded"
          error={latest.error}
          retry={() => void latest.refetch()}
        />
      </PageSection>
    );
  }
  // Until both have answered, so a pinned one never shows here for a moment.
  const isLoading = latest.isPending || (leavesOutPinned && pending.isPending);
  const pinned = new Set(pending.data?.items.map(announcement => announcement.id));
  const items = isLoading
    ? []
    : (latest.data?.items ?? [])
        .filter(announcement => !pinned.has(announcement.id))
        .slice(0, ANNOUNCEMENTS_SHOWN);
  if (!isLoading && items.length === 0) return null;

  return (
    <PageSection heading="Announcements">
      <ListView
        aria-label="Latest announcements"
        items={items}
        dependencies={[now]}
        loadingState={isLoading ? 'loading' : 'idle'}>
        {announcement => (
          <ListViewItem
            id={announcement.id}
            href={postHref(announcement.postId)}
            textValue={announcement.title}>
            <Text>{announcement.title}</Text>
            <Text slot="description">{announcementLine(announcement, now)}</Text>
          </ListViewItem>
        )}
      </ListView>
    </PageSection>
  );
}

/** "Open · 12 members", or with "Archived" for an archived group, as the Groups page says it. */
function groupLine(group: GroupSummary): string {
  return [
    PRIVACY_LABELS[group.privacy],
    plural(group.memberCount, 'member', 'members'),
    group.archivedAt ? 'Archived' : null
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The groups with the latest posts, newest first; those with none last, in the server's order. */
function latestGroups(groups: readonly GroupSummary[]): GroupSummary[] {
  return [...groups]
    .sort((a, b) => (b.lastPostAt ?? '').localeCompare(a.lastPostAt ?? ''))
    .slice(0, GROUPS_SHOWN);
}

/**
 * The reader's groups with the latest posts, then all of them on the Groups page. The list is
 * Home's own (the composer loads it), so it's usually there already.
 */
function GroupsPanel() {
  const mine = useQuery(myGroupsQuery);

  let body;
  if (mine.isError && mine.data === undefined) {
    body = (
      <PanelError
        heading="Your groups couldn’t be loaded"
        error={mine.error}
        retry={() => void mine.refetch()}
      />
    );
  } else if (mine.data?.items.length === 0) {
    body = (
      <>
        <p className={note}>You’re not in any groups yet.</p>
        <div>
          <Link href="/groups" isStandalone>
            Find groups
          </Link>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <ListView
          aria-label="Your groups"
          items={latestGroups(mine.data?.items ?? [])}
          loadingState={mine.isPending ? 'loading' : 'idle'}>
          {group => (
            <ListViewItem id={group.id} href={groupHref(group.id)} textValue={group.name}>
              <PrivacyIcon privacy={group.privacy} />
              <Text>{group.name}</Text>
              <Text slot="description">{groupLine(group)}</Text>
            </ListViewItem>
          )}
        </ListView>
        {mine.data && (
          <div>
            <Link href="/groups" isStandalone>
              All your groups
            </Link>
          </div>
        )}
      </>
    );
  }
  return <PageSection heading="Your groups">{body}</PageSection>;
}

/**
 * The reader's latest conversations, with their unread counts, then the Chat page. The list is
 * Chat's own, kept live by the realtime stream (chat/liveChat.ts), and checked every minute
 * without it. Not there when the reader has none; "New chat" stays on the Chat page, the one
 * accent there.
 */
function ChatsPanel() {
  const readerId = useCurrentUser()?.id ?? '';
  const refetchInterval = useLivePollInterval(CHAT_REFRESH_MS);
  const conversations = useInfiniteQuery({...conversationsQuery, refetchInterval});
  const shown = listedConversations(conversations.data).slice(0, CHATS_SHOWN);

  if (conversations.isError && conversations.data === undefined) {
    return (
      <PageSection heading="Chats">
        <PanelError
          heading="Your conversations couldn’t be loaded"
          error={conversations.error}
          retry={() => void conversations.refetch()}
        />
      </PageSection>
    );
  }
  if (conversations.data && shown.length === 0) return null;

  return (
    <PageSection heading="Chats">
      <ConversationList
        aria-label="Chats"
        items={shown.map(conversation => conversationItem(conversation, readerId))}
        loadingState={conversations.isPending ? 'loading' : 'idle'}
      />
      {conversations.data && (
        <div>
          <Link href="/chat" isStandalone>
            Open Chat
          </Link>
        </div>
      )}
    </PageSection>
  );
}
