import type { OrgChartPerson } from '@beacon/core';
import { InlineAlert, Text } from '@beacon/ui-native';
import { useCallback } from 'react';
import { OrgChartLevel } from '@/components/OrgChartLevel';
import { StackScroll } from '@/components/Screen';
import { usePagedList } from '@/lib/engagement/usePagedList';
import { getOrgChartTop } from '@/lib/orgChartApi';
import { useApi } from '@/lib/session';

/**
 * The top of the org chart: people without an active manager, those with reports first. Each
 * manager opens their own screen, one level down; anyone else opens their profile.
 */
export default function OrgChartTopScreen() {
  const api = useApi();
  const load = useCallback((cursor: string | null, signal: AbortSignal) => getOrgChartTop(api, { cursor }, signal), [api]);
  const list = usePagedList<OrgChartPerson>(load, (person) => person.id);
  const { state } = list;
  const flat = state.status === 'done' && state.items.length > 0 && state.items.every((person) => person.reportCount === 0);
  return (
    <StackScroll refreshing={state.request === 'refresh' && state.status === 'loading'} onRefresh={list.refresh}>
      <Text tone="subdued">Everyone by reporting line, from the top of the organisation. Open a manager to see their direct reports.</Text>
      {flat ? (
        <InlineAlert variant="informative" title="No reporting lines yet">
          Nobody here has a manager in Beacon yet, so everyone is at the top.
        </InlineAlert>
      ) : null}
      <OrgChartLevel list={list} loadingLabel="Loading the org chart" />
    </StackScroll>
  );
}
