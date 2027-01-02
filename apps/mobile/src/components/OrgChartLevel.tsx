// The org chart on mobile (Markab): a person as a row, and a level of the chart (the top, or
// someone's direct reports) as a group of rows, 100 at a time with "Show more".

import type { OrgChartPerson } from '@beacon/core';
import { Button, ListGroup, ListItem, ProgressCircle, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { ErrorNotice } from '@/components/ErrorNotice';
import { PersonAvatar } from '@/components/PersonAvatar';
import type { PagedList } from '@/lib/engagement/usePagedList';
import { chartRowAction, chartRowHint, chartRowLabel, reportsText } from '@/lib/orgChart';
import { jobLine } from '@/lib/profile';

/** A person in the chart: a manager opens their own org chart screen, anyone else their profile. */
export function OrgChartRow({ person }: { person: OrgChartPerson }) {
  const router = useRouter();
  const drillsDown = person.reportCount > 0;
  return (
    <ListItem
      title={person.displayName}
      strong
      description={jobLine(person)}
      meta={drillsDown ? [reportsText(person.reportCount)] : []}
      leading={<PersonAvatar person={person} size={44} />}
      chevron={drillsDown}
      accessibilityLabel={chartRowLabel(person)}
      accessibilityHint={chartRowHint(person)}
      onPress={() => router.push(chartRowAction(person))}
    />
  );
}

export interface OrgChartLevelProps {
  list: PagedList<OrgChartPerson>;
  /** The group's heading, e.g. "Direct reports (4)". */
  title?: string;
  /** Read out while the first page loads, e.g. "Loading the org chart". */
  loadingLabel: string;
}

/** A level of the chart, in a page that scrolls as a whole: more people come from "Show more". */
export function OrgChartLevel({ list, title, loadingLabel }: OrgChartLevelProps) {
  const { spacing } = useTheme();
  const { state } = list;
  if (state.items.length === 0) {
    if (state.status === 'loading') {
      return (
        <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
          <ProgressCircle label={loadingLabel} size="S" />
        </View>
      );
    }
    if (state.status === 'error' && state.error !== null) return <ErrorNotice error={state.error} onRetry={list.retry} />;
    return null;
  }
  const loadingMore = state.request === 'load-more' && state.status === 'loading';
  return (
    <View style={{ gap: spacing[300] }}>
      <ListGroup title={title}>
        {state.items.map((person) => (
          <OrgChartRow key={person.id} person={person} />
        ))}
      </ListGroup>
      {state.status === 'error' && state.error !== null ? (
        <ErrorNotice error={state.error} onRetry={list.retry} />
      ) : state.nextCursor !== null || loadingMore ? (
        <Button variant="secondary" fillStyle="outline" isPending={loadingMore} onPress={list.loadMore}>
          Show more people
        </Button>
      ) : null}
    </View>
  );
}
