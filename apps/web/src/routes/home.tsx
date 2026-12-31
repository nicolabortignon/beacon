import type {GroupRef, GroupSummary} from '@beacon/core';
import {ButtonGroup, Content, Heading, IllustratedMessage, LinkButton} from '@react-spectrum/s2';
import {useQueries, useQuery} from '@tanstack/react-query';
import {PageLayout} from '../app/PageLayout';
import {PostComposer} from '../composer';
import {groupQuery, groupRefOf, myGroupsQuery} from '../lib/groups';
import {Feed} from '../posts/Feed';

/**
 * `summary.viewerCanPost`, or undefined from a server that doesn't send it yet.
 *
 * TEMPORARY: drop this (and the details fallback below) once every server sends the field.
 */
function canPostFromSummary(summary: GroupSummary): boolean | undefined {
  return (summary as Partial<Pick<GroupSummary, 'viewerCanPost'>>).viewerCanPost;
}

/**
 * The groups the reader may post in, by the server's word (`viewerCanPost`), or undefined while
 * that's being found out. Archived groups take no posts. For a summary without the flag, the
 * group's details are asked for (and shared with the group pages' cache).
 */
function useGroupsToPostIn(): GroupRef[] | undefined {
  const mine = useQuery(myGroupsQuery);
  const candidates = (mine.data?.items ?? []).filter(group => group.archivedAt === null);
  const unknown = candidates.filter(group => canPostFromSummary(group) === undefined);
  const details = useQueries({queries: unknown.map(group => groupQuery(group.id))});
  if (mine.isPending || details.some(detail => detail.isPending)) return undefined;
  const canPostThere = new Map(
    details.flatMap(detail => (detail.data ? [[detail.data.id, detail.data.viewer.canPost]] : []))
  );
  return candidates
    .filter(group => canPostFromSummary(group) ?? canPostThere.get(group.id) ?? false)
    .map(groupRefOf);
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
