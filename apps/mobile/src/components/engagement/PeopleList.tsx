// A screen-long list of people loaded a page at a time: who reacted, who has seen a post, who voted
// for an option. Pull to refresh, the next page near the end, and what an empty or failed list means.

import type { UserSummary } from '@beacon/core';
import { ListItem, MAX_CONTENT_WIDTH, ProgressCircle, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import type { ReactElement, ReactNode } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import type { IconName } from '@/components/Icon';
import { PersonAvatar } from '@/components/PersonAvatar';
import type { ApiError } from '@/lib/api';
import type { PagedList } from '@/lib/engagement/usePagedList';
import { jobLine } from '@/lib/profile';

export interface PeopleListProps<T> {
  list: PagedList<T>;
  personOf: (item: T) => UserSummary;
  /** A line in Geist Mono under the person, e.g. "Seen 5 minutes ago". */
  metaOf?: (item: T) => string | null;
  /** After the person's name, e.g. their reaction. Not interactive. */
  trailingOf?: (item: T) => ReactNode;
  /** The row's accessible name, when the trailing part needs saying. */
  labelOf?: (item: T) => string;
  header?: ReactElement | null;
  empty: { readonly icon: IconName; readonly title: string; readonly description: string };
  /** Read out while the first page loads, e.g. "Loading reactions". */
  loadingLabel: string;
  /** What to show instead of the usual notice for some errors, e.g. a 403. */
  renderError?: (error: ApiError) => ReactElement | null;
}

export function PeopleList<T>({ list, personOf, metaOf, trailingOf, labelOf, header, empty, loadingLabel, renderError }: PeopleListProps<T>) {
  const { spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { state } = list;
  const first = state.request === 'search';
  const emptyView =
    first && state.status === 'loading' ? (
      <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
        <ProgressCircle label={loadingLabel} />
      </View>
    ) : state.status === 'error' && state.error !== null && state.items.length === 0 ? (
      (renderError?.(state.error) ?? <ErrorNotice error={state.error} onRetry={list.retry} />)
    ) : state.status === 'done' ? (
      <View style={{ minHeight: 320 }}>
        <EmptyState icon={empty.icon} title={empty.title} description={empty.description} />
      </View>
    ) : undefined;
  const footer =
    state.request === 'load-more' && state.status === 'loading' ? (
      <View style={{ paddingVertical: spacing[400], alignItems: 'center' }}>
        <ProgressCircle label="Loading more people" />
      </View>
    ) : state.status === 'error' && state.error !== null && state.items.length > 0 ? (
      <ErrorNotice error={state.error} onRetry={list.retry} style={{ marginTop: spacing[300] }} />
    ) : undefined;

  return (
    <FlatList<T>
      data={state.items}
      keyExtractor={(item) => personOf(item).id}
      renderItem={({ item }) => {
        const person = personOf(item);
        const meta = metaOf?.(item) ?? null;
        return (
          <ListItem
            title={person.displayName}
            strong
            description={jobLine(person)}
            meta={meta === null ? [] : [meta]}
            leading={<PersonAvatar person={person} size={44} />}
            trailing={trailingOf?.(item)}
            accessibilityLabel={labelOf?.(item)}
            accessibilityHint="Opens their profile"
            onPress={() => router.push({ pathname: '/people/[id]', params: { id: person.id } })}
          />
        );
      }}
      ListHeaderComponent={header ?? undefined}
      ListEmptyComponent={emptyView}
      ListFooterComponent={footer}
      onEndReached={list.loadMore}
      onEndReachedThreshold={0.5}
      refreshing={state.request === 'refresh' && state.status === 'loading'}
      onRefresh={list.refresh}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        paddingTop: spacing[200],
        paddingBottom: insets.bottom + spacing[500],
        paddingHorizontal: spacing[200],
        width: '100%',
        maxWidth: MAX_CONTENT_WIDTH,
        alignSelf: 'center',
      }}
    />
  );
}
