import type { SeenByEntry } from '@beacon/core';
import { Text, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { PeopleList } from '@/components/engagement/PeopleList';
import { isProblem } from '@/lib/api';
import { listSeenBy } from '@/lib/engagementApi';
import { usePagedList } from '@/lib/engagement/usePagedList';
import { useApi } from '@/lib/session';
import { formatTimeAgo, parseTime } from '@/lib/time';
import { useNow } from '@/lib/useNow';

/** Who has seen a post, newest first: for its author and the group's admins and moderators. */
export default function SeenByScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { spacing } = useTheme();
  const now = useNow();
  const [total, setTotal] = useState<number | null>(null);
  const load = useCallback(
    async (cursor: string | null, signal: AbortSignal) => {
      const result = await listSeenBy(api, id, { cursor }, signal);
      if (result.ok && cursor === null) setTotal(result.data.total);
      return result;
    },
    [api, id],
  );
  const list = usePagedList<SeenByEntry>(load, (entry) => entry.user.id);
  const header =
    total !== null && total > 0 ? (
      <View style={{ paddingHorizontal: spacing[300], paddingBottom: spacing[200] }}>
        <Text variant="meta">{total === 1 ? 'Seen by 1 person' : `Seen by ${total.toLocaleString('en-GB')} people`}</Text>
      </View>
    ) : null;
  return (
    <PeopleList
      list={list}
      personOf={(entry) => entry.user}
      metaOf={(entry) => {
        const seen = parseTime(entry.seenAt);
        return seen === null ? null : `Seen ${formatTimeAgo(seen, now)}`;
      }}
      header={header}
      loadingLabel="Loading who has seen the post"
      empty={{ icon: 'people', title: 'Nobody has seen this post yet', description: 'People who see it appear here, newest first. Its author doesn’t count.' }}
      renderError={(error) =>
        isProblem(error, 'forbidden') ? (
          <View style={{ minHeight: 320 }}>
            <EmptyState icon="lock" title="You can’t see who has seen this post" description="Only its author and the group’s admins and moderators can." />
          </View>
        ) : null
      }
    />
  );
}
