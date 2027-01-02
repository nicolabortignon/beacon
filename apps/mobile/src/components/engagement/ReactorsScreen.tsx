// "Who reacted" to a post, a comment or a chat message (Bellatrix): newest first, with a segmented
// control for All and each reaction people used (their counts come with the route, from the summary
// or chip that was pressed).

import { REACTION_EMOJI, type ReactionType } from '@beacon/core';
import { SegmentedControl, useTheme } from '@beacon/ui-native';
import { useCallback, useMemo, useState } from 'react';
import { ScrollView, Text as NativeText, View } from 'react-native';
import { PeopleList } from '@/components/engagement/PeopleList';
import { listMessageReactors } from '@/lib/chat/chatApi';
import { listReactors, type ReactionTarget } from '@/lib/engagementApi';
import { REACTION_LABELS, parseReactionCountsParam } from '@/lib/engagement/reactions';
import { usePagedList } from '@/lib/engagement/usePagedList';
import { useApi } from '@/lib/session';

type Filter = ReactionType | 'all';

/** Segments share the screen's width; past this many they scroll sideways at a readable size. */
const SEGMENTS_THAT_FIT = 4;
const SEGMENT_MIN_WIDTH = 72;

/** A chat message, for "Who reacted": its conversation and its ID. */
export interface MessageReactionTarget {
  readonly kind: 'message';
  readonly conversationId: string;
  readonly id: string;
}

export function ReactorsScreen({ target, countsParam }: { target: ReactionTarget | MessageReactionTarget; countsParam: unknown }) {
  const api = useApi();
  const { spacing } = useTheme();
  const counts = useMemo(() => parseReactionCountsParam(countsParam), [countsParam]);
  const [filter, setFilter] = useState<Filter>('all');
  const { kind, id } = target;
  const conversationId = target.kind === 'message' ? target.conversationId : null;
  const load = useCallback(
    (cursor: string | null, signal: AbortSignal) => {
      const query = { type: filter === 'all' ? null : filter, cursor };
      if (kind === 'message') return listMessageReactors(api, conversationId ?? '', id, query, signal);
      return listReactors(api, { kind, id }, query, signal);
    },
    [api, kind, id, conversationId, filter],
  );
  const list = usePagedList(load, (reactor) => reactor.user.id);

  const total = counts.reduce((sum, entry) => sum + entry.count, 0);
  const options = [
    { value: 'all' as Filter, label: total > 0 ? `All ${total.toLocaleString('en-GB')}` : 'All', accessibilityLabel: total > 0 ? `All reactions, ${total}` : 'All reactions' },
    ...counts.map((entry) => ({
      value: entry.type as Filter,
      label: `${REACTION_EMOJI[entry.type]} ${entry.count.toLocaleString('en-GB')}`,
      accessibilityLabel: `${REACTION_LABELS[entry.type]}, ${entry.count}`,
    })),
  ];
  const control =
    options.length > 1 ? (
      <SegmentedControl
        label="Show reactions"
        options={options}
        value={filter}
        onChange={setFilter}
        style={options.length > SEGMENTS_THAT_FIT ? { minWidth: options.length * SEGMENT_MIN_WIDTH } : undefined}
      />
    ) : null;
  const header =
    control === null ? null : (
      <View style={{ paddingHorizontal: spacing[200], paddingBottom: spacing[300] }}>
        {options.length > SEGMENTS_THAT_FIT ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {control}
          </ScrollView>
        ) : (
          control
        )}
      </View>
    );

  return (
    <PeopleList
      list={list}
      personOf={(reactor) => reactor.user}
      trailingOf={(reactor) => (
        <NativeText style={{ fontSize: 22, lineHeight: 28 }} accessible={false}>
          {REACTION_EMOJI[reactor.type]}
        </NativeText>
      )}
      labelOf={(reactor) => `${reactor.user.displayName}, ${REACTION_LABELS[reactor.type]}`}
      header={header}
      loadingLabel="Loading reactions"
      empty={{
        icon: 'people',
        title: filter === 'all' ? 'No reactions yet' : `No ${REACTION_LABELS[filter]} reactions`,
        description: 'People who react appear here, newest first.',
      }}
    />
  );
}
