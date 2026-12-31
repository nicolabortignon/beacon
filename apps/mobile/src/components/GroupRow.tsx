import type { GroupSummary } from '@beacon/core';
import { Badge, ListItem } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { GroupAvatar } from '@/components/GroupAvatar';
import { groupMeta, roleLabel } from '@/lib/groups';

/** A group in a list; opens the group. */
export function GroupRow({ group, now }: { group: GroupSummary; now: number }) {
  const router = useRouter();
  const meta = groupMeta(group, now);
  const role = group.viewerRole === 'admin' || group.viewerRole === 'moderator' ? roleLabel(group.viewerRole) : null;
  return (
    <ListItem
      title={group.name}
      strong
      meta={[meta]}
      leading={<GroupAvatar name={group.name} />}
      trailing={
        role !== null ? (
          // Part of the row's spoken label below.
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Badge>{role}</Badge>
          </View>
        ) : undefined
      }
      accessibilityLabel={[group.name, role !== null ? `you're ${role === 'Admin' ? 'an admin' : 'a moderator'}` : null, meta].filter((part) => part !== null).join(', ')}
      accessibilityHint="Opens the group"
      onPress={() => router.push({ pathname: '/groups/[id]', params: { id: group.id } })}
    />
  );
}
