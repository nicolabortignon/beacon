import type { ConversationMember } from '@beacon/core';
import { ListGroup, ListItem, ProgressCircle, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { PersonAvatar } from '@/components/PersonAvatar';
import { StackScroll } from '@/components/Screen';
import { isProblem, type ApiError } from '@/lib/api';
import { listConversationMembers } from '@/lib/chat/chatApi';
import { jobLine } from '@/lib/profile';
import { useApi, useSession } from '@/lib/session';

type PeopleState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly members: readonly ConversationMember[] }
  | { readonly status: 'error'; readonly error: ApiError };

/** Everyone in a group conversation, admins first, then by name; each opens their profile. */
export default function ConversationPeopleScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { user } = useSession();
  const router = useRouter();
  const { spacing } = useTheme();
  const [state, setState] = useState<PeopleState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await listConversationMembers(api, id, signal);
      if (result.ok) setState({ status: 'loaded', members: result.data.items });
      else if (result.error.kind !== 'aborted') setState({ status: 'error', error: result.error });
    },
    [api, id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  if (state.status === 'loading') {
    return (
      <StackScroll>
        <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
          <ProgressCircle label="Loading people" />
        </View>
      </StackScroll>
    );
  }

  if (state.status === 'error') {
    return (
      <StackScroll refreshing={refreshing} onRefresh={refresh}>
        {isProblem(state.error, 'not_found') ? (
          <View style={{ minHeight: 320 }}>
            <EmptyState icon="chat" title="This conversation isn’t available" description="You may have left it or been removed, or the link is wrong." />
          </View>
        ) : (
          <ErrorNotice error={state.error} onRetry={() => void load()} />
        )}
      </StackScroll>
    );
  }

  const { members } = state;
  return (
    <StackScroll refreshing={refreshing} onRefresh={refresh}>
      <ListGroup title={members.length === 1 ? '1 person' : `${members.length} people`}>
        {members.map((member) => (
          <ListItem
            key={member.user.id}
            title={member.user.displayName}
            strong
            description={jobLine(member.user)}
            meta={[member.user.id === user?.id ? 'You' : null, member.role === 'admin' ? 'Admin' : null, member.active ? null : 'Deactivated']}
            leading={<PersonAvatar person={member.user} size={44} />}
            onPress={() => router.push({ pathname: '/people/[id]', params: { id: member.user.id } })}
            accessibilityHint="Opens their profile"
          />
        ))}
      </ListGroup>
    </StackScroll>
  );
}
