import { ACTIVE_NOW_TEXT, ListGroup, ListItem, ProgressCircle, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo } from 'react';
import { View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { PersonAvatar } from '@/components/PersonAvatar';
import { StackScroll } from '@/components/Screen';
import { isProblem } from '@/lib/api';
import { memberDescription } from '@/lib/chat/model';
import { useActivePeople, usePresenceWatch } from '@/lib/chat/useChatPresence';
import { useConversationPeople } from '@/lib/chat/useConversationPeople';
import { useApi, useSession } from '@/lib/session';

/**
 * Everyone in a group conversation, admins first, then by name; each opens their profile. Under each
 * person's job, who added them and what they chose (Bellatrix), read with their name. It follows
 * the conversation live: people added, removed or made admin show without pulling to refresh.
 * Someone active in Beacon now has a dot on their avatar and "Active now" with their details
 * (Betelgeuse); the first 50 people are watched.
 */
export default function ConversationPeopleScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { user } = useSession();
  const router = useRouter();
  const { spacing } = useTheme();
  const { state, refreshing, refresh, reload } = useConversationPeople(api, id);
  const shown = useMemo(() => (state.status === 'loaded' ? state.members.map((member) => member.user.id) : []), [state]);
  usePresenceWatch(`people:${id}`, shown);
  const active = useActivePeople();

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
          <ErrorNotice error={state.error} onRetry={reload} />
        )}
      </StackScroll>
    );
  }

  const { members } = state;
  return (
    <StackScroll refreshing={refreshing} onRefresh={refresh}>
      <ListGroup title={members.length === 1 ? '1 person' : `${members.length} people`}>
        {members.map((member) => {
          const isActive = member.user.id !== user?.id && active.has(member.user.id);
          return (
            <ListItem
              key={member.user.id}
              title={member.user.displayName}
              strong
              description={memberDescription(member, user?.id)}
              meta={[member.user.id === user?.id ? 'You' : null, member.role === 'admin' ? 'Admin' : null, member.active ? null : 'Deactivated', isActive ? ACTIVE_NOW_TEXT : null]}
              leading={<PersonAvatar person={member.user} size={44} isActive={isActive} />}
              onPress={() => router.push({ pathname: '/people/[id]', params: { id: member.user.id } })}
              accessibilityHint="Opens their profile"
            />
          );
        })}
      </ListGroup>
    </StackScroll>
  );
}
