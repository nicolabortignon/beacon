import type { UserSummary } from '@beacon/core';
import { Avatar, ListItem } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { jobLine } from '@/lib/profile';

/** A person in a list (directory, manager, reports); opens their profile. */
export function PersonRow({ person }: { person: UserSummary }) {
  const router = useRouter();
  return (
    <ListItem
      title={person.displayName}
      strong
      description={jobLine(person)}
      leading={<Avatar name={person.displayName} id={person.id} size={44} />}
      onPress={() => router.push({ pathname: '/people/[id]', params: { id: person.id } })}
      accessibilityHint="Opens their profile"
    />
  );
}
