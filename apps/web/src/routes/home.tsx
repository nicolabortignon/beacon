import type {GroupRef} from '@beacon/core';
import {ButtonGroup, Content, Heading, IllustratedMessage, LinkButton} from '@react-spectrum/s2';
import {useQuery} from '@tanstack/react-query';
import {PinnedAnnouncements} from '../announcements/PinnedAnnouncements';
import {PageLayout} from '../app/PageLayout';
import {PostComposer} from '../composer';
import {groupRefOf, myGroupsQuery} from '../lib/groups';
import {Feed} from '../posts/Feed';

/**
 * The groups the reader may post in, by the server's word (`viewerCanPost`), or undefined while
 * the reader's groups are loading. Archived groups take no posts.
 */
function useGroupsToPostIn(): GroupRef[] | undefined {
  const mine = useQuery(myGroupsQuery);
  if (mine.isPending) return undefined;
  return (mine.data?.items ?? [])
    .filter(group => group.archivedAt === null && group.viewerCanPost)
    .map(groupRefOf);
}

/**
 * The home feed: the reader's pending announcements pinned at the top, then posts from every group
 * they're in, newest first. One reading column, centred, with nothing beside it at any width (the
 * owner, 2027-01-02): the reader's groups and chats are in the Groups and Chat tabs.
 */
export function HomePage() {
  const groups = useGroupsToPostIn();
  return (
    <PageLayout title="Home" width="reading">
      <PinnedAnnouncements />
      {groups && groups.length > 0 && <PostComposer groups={groups} showPicker />}
      <Feed
        source={{kind: 'home'}}
        label="Home feed"
        emptyState={
          <IllustratedMessage>
            <Heading>Your feed is empty</Heading>
            <Content>Posts from the groups you’re in appear here. Find a group to join.</Content>
            <ButtonGroup>
              <LinkButton href="/groups" variant="secondary">
                Find groups
              </LinkButton>
            </ButtonGroup>
          </IllustratedMessage>
        }
      />
    </PageLayout>
  );
}
