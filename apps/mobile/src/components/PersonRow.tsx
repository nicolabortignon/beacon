import type { UserSummary } from '@beacon/core';
import { ListItem } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { PersonAvatar } from '@/components/PersonAvatar';
import { jobLine } from '@/lib/profile';

/** A person in a list (directory, manager, reports); opens their profile. */
export function PersonRow({ person }: { person: UserSummary }) {
  const router = useRouter();
  return (
    <ListItem
      title={person.displayName}
      strong
      description={jobLine(person)}
      leading={<PersonAvatar person={person} size={44} />}
      onPress={() => router.push({ pathname: '/people/[id]', params: { id: person.id } })}
      accessibilityHint="Opens their profile"
    />
  );
}
