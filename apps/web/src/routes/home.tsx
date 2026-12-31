import type {GroupRef} from '@beacon/core';
import {ButtonGroup, Content, Heading, IllustratedMessage, LinkButton} from '@react-spectrum/s2';
import {useQueries, useQuery} from '@tanstack/react-query';
import {PageLayout} from '../app/PageLayout';
import {PostComposer} from '../composer';
import {groupQuery, groupRefOf, myGroupsQuery} from '../lib/groups';
import {Feed} from '../posts/Feed';

/**
 * The groups the reader may post in, by the server's `viewer.canPost`, or undefined while that's
 * being found out. Group summaries don't carry the flag, so each unarchived group's details are
 * asked for (and shared with the group pages' cache).
 */
function useGroupsToPostIn(): GroupRef[] | undefined {
  const mine = useQuery(myGroupsQuery);
  const candidates = (mine.data?.items ?? []).filter(group => group.archivedAt === null);
  const details = useQueries({queries: candidates.map(group => groupQuery(group.id))});
  if (mine.isPending || details.some(detail => detail.isPending)) return undefined;
  return details.flatMap(detail =>
    detail.data?.viewer.canPost ? [groupRefOf(detail.data)] : []
  );
}

/** The home feed: posts from every group the reader is in, newest first. */
export function HomePage() {
  const groups = useGroupsToPostIn();
  return (
    <PageLayout title="Home" isNarrow>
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
