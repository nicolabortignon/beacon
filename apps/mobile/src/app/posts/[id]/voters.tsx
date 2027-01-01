import type { Voter } from '@beacon/core';
import { Text, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { View } from 'react-native';
import { PeopleList } from '@/components/engagement/PeopleList';
import { listVoters } from '@/lib/engagementApi';
import { usePagedList } from '@/lib/engagement/usePagedList';
import { useApi } from '@/lib/session';
import { formatTimeAgo, parseTime } from '@/lib/time';
import { useNow } from '@/lib/useNow';

/** Who voted for one of a poll's options, newest first. `option` is its text, for the heading. */
export default function VotersScreen() {
  const { id, optionId, option } = useLocalSearchParams<{ id: string; optionId: string; option?: string }>();
  const api = useApi();
  const { spacing } = useTheme();
  const now = useNow();
  const load = useCallback((cursor: string | null, signal: AbortSignal) => listVoters(api, id, optionId, { cursor }, signal), [api, id, optionId]);
  const list = usePagedList<Voter>(load, (voter) => voter.user.id);
  const header =
    typeof option === 'string' && option !== '' ? (
      <View style={{ paddingHorizontal: spacing[300], paddingBottom: spacing[200] }}>
        <Text variant="titleSm" accessibilityRole="header">
          {`Voted for ‘${option}’`}
        </Text>
      </View>
    ) : null;
  return (
    <PeopleList
      list={list}
      personOf={(voter) => voter.user}
      metaOf={(voter) => {
        const voted = parseTime(voter.votedAt);
        return voted === null ? null : `Voted ${formatTimeAgo(voted, now)}`;
      }}
      header={header}
      loadingLabel="Loading voters"
      empty={{ icon: 'people', title: 'Nobody has voted for this yet', description: 'People who choose it appear here, newest first.' }}
    />
  );
}
