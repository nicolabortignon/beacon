import type { OrgChartChain, OrgChartPerson } from '@beacon/core';
import { Button, ListGroup, ProgressCircle, Text, useTheme } from '@beacon/ui-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { ErrorNotice } from '@/components/ErrorNotice';
import { OrgChartLevel, OrgChartRow } from '@/components/OrgChartLevel';
import { PersonAvatar } from '@/components/PersonAvatar';
import { StackScroll } from '@/components/Screen';
import type { ApiError } from '@/lib/api';
import { usePagedList } from '@/lib/engagement/usePagedList';
import { directReportsHeading, reportsText, reportsToOf, subjectOf } from '@/lib/orgChart';
import { getOrgChartChain, getOrgChartReports } from '@/lib/orgChartApi';
import { jobLine } from '@/lib/profile';
import { useApi } from '@/lib/session';

type ChainState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly chain: OrgChartChain }
  | { readonly status: 'error'; readonly error: ApiError };

/**
 * One person's place in the org chart: who they are, the managers above them ("Reports to", from
 * the top down, each opening their own screen) and their direct reports. Back goes up one step.
 */
export default function OrgChartPersonScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { spacing } = useTheme();
  const [chain, setChain] = useState<ChainState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);

  const loadChain = useCallback(
    async (signal?: AbortSignal) => {
      const result = await getOrgChartChain(api, id, signal);
      if (result.ok) setChain({ status: 'loaded', chain: result.data });
      else if (result.error.kind !== 'aborted') setChain({ status: 'error', error: result.error });
    },
    [api, id],
  );
  useEffect(() => {
    const controller = new AbortController();
    loadChain(controller.signal);
    return () => controller.abort();
  }, [loadChain]);

  const loadReports = useCallback((cursor: string | null, signal: AbortSignal) => getOrgChartReports(api, id, { cursor }, signal), [api, id]);
  const reports = usePagedList<OrgChartPerson>(loadReports, (person) => person.id);

  const refresh = async () => {
    setRefreshing(true);
    reports.refresh();
    await loadChain();
    setRefreshing(false);
  };

  if (chain.status === 'loading') {
    return (
      <StackScroll>
        <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
          <ProgressCircle label="Loading the org chart" />
        </View>
      </StackScroll>
    );
  }

  if (chain.status === 'error') {
    const missing = chain.error.kind === 'http' && chain.error.status === 404;
    return (
      <StackScroll refreshing={refreshing} onRefresh={refresh}>
        {missing ? (
          <View style={{ gap: spacing[100], paddingVertical: spacing[600] }}>
            <Text variant="headingXs" style={{ textAlign: 'center' }}>
              This person isn't in the org chart
            </Text>
            <Text tone="subdued" style={{ textAlign: 'center' }}>
              They may have left the organisation, or the link may be out of date.
            </Text>
          </View>
        ) : (
          <ErrorNotice error={chain.error} onRetry={refresh} />
        )}
      </StackScroll>
    );
  }

  const person = subjectOf(chain.chain);
  const above = reportsToOf(chain.chain);
  return (
    <StackScroll refreshing={refreshing} onRefresh={refresh}>
      <Stack.Screen options={{ title: person.displayName }} />
      <PersonHeader person={person} />
      {above.length > 0 ? (
        <ListGroup title="Reports to">
          {above.map((manager) => (
            <OrgChartRow key={manager.id} person={manager} />
          ))}
        </ListGroup>
      ) : null}
      {person.reportCount > 0 ? (
        <OrgChartLevel list={reports} title={directReportsHeading(person.reportCount)} loadingLabel="Loading direct reports" />
      ) : (
        <View style={{ gap: spacing[100] }}>
          <Text variant="titleSm" accessibilityRole="header">
            Direct reports
          </Text>
          <Text tone="subdued">Nobody reports to {person.displayName}.</Text>
        </View>
      )}
    </StackScroll>
  );
}

/** Photo (or initials), name, job and number of reports, centred, with a way to their profile. */
function PersonHeader({ person }: { person: OrgChartPerson }) {
  const router = useRouter();
  const { spacing } = useTheme();
  const job = jobLine(person);
  return (
    <View style={{ alignItems: 'center', gap: spacing[200] }}>
      <PersonAvatar person={person} size={72} />
      <View style={{ alignItems: 'center', gap: spacing[75] }}>
        <Text variant="headingSm" style={{ textAlign: 'center' }}>
          {person.displayName}
        </Text>
        {job !== null ? (
          <Text tone="subdued" style={{ textAlign: 'center' }}>
            {job}
          </Text>
        ) : null}
        <Text variant="meta">{reportsText(person.reportCount)}</Text>
      </View>
      <Button
        variant="secondary"
        fillStyle="outline"
        accessibilityHint={`Opens ${person.displayName}'s profile`}
        onPress={() => router.push({ pathname: '/people/[id]', params: { id: person.id } })}
      >
        View profile
      </Button>
    </View>
  );
}
