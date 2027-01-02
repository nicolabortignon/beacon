// A person's profile, shared by the Me tab and the People directory.

import type { User } from '@beacon/core';
import { Badge, ListGroup, Text, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { Linking, Pressable, View } from 'react-native';
import { PersonAvatar } from '@/components/PersonAvatar';
import { factDirectoryLink, jobLine, profileFacts, roleLabel, type ProfileFact } from '@/lib/profile';

type HeaderUser = Pick<User, 'id' | 'displayName' | 'jobTitle' | 'department' | 'orgRole' | 'status' | 'photo'>;

/** Photo (or initials), name, job and role, centred. */
export function ProfileHeader({ user }: { user: HeaderUser }) {
  const { spacing } = useTheme();
  const job = jobLine(user);
  const role = roleLabel(user.orgRole);
  const deactivated = user.status === 'deactivated';
  return (
    <View style={{ alignItems: 'center', gap: spacing[200] }}>
      <PersonAvatar person={user} size={88} />
      <View style={{ alignItems: 'center', gap: spacing[75] }}>
        <Text variant="headingSm" style={{ textAlign: 'center' }}>
          {user.displayName}
        </Text>
        {job !== null ? (
          <Text tone="subdued" style={{ textAlign: 'center' }}>
            {job}
          </Text>
        ) : null}
      </View>
      {role !== null || deactivated ? (
        <View style={{ flexDirection: 'row', gap: spacing[100] }}>
          {role !== null ? <Badge>{role}</Badge> : null}
          {deactivated ? <Badge variant="notice">Deactivated</Badge> : null}
        </View>
      ) : null}
    </View>
  );
}

export interface ProfileFactsProps {
  user: Pick<User, 'email' | 'pronouns' | 'department' | 'location' | 'timeZone' | 'bio' | 'displayName'>;
  /** Lets the email open the mail app; off on the person's own profile. */
  linkEmail?: boolean;
  /** Lists the department, and lets it and the location open the directory filtered by them (Canopus). */
  linkDirectory?: boolean;
}

/** Contact details and facts, then the bio. */
export function ProfileFacts({ user, linkEmail = false, linkDirectory = false }: ProfileFactsProps) {
  const { spacing } = useTheme();
  const router = useRouter();
  const facts = profileFacts(user, Date.now(), { withDepartment: linkDirectory });
  const bio = user.bio?.trim() ?? '';
  const link = (fact: ProfileFact): { onPress: () => void; hint: string } | undefined => {
    if (fact.key === 'email') {
      return linkEmail
        ? { onPress: () => Linking.openURL(`mailto:${fact.value}`).catch(() => undefined), hint: `Writes an email to ${user.displayName}` }
        : undefined;
    }
    const directory = linkDirectory ? factDirectoryLink(fact) : null;
    return directory !== null ? { onPress: () => router.push(directory.href), hint: directory.hint } : undefined;
  };
  return (
    <View style={{ gap: spacing[500] }}>
      <ListGroup title="Contact and details">
        {facts.map((fact) => (
          <FactRow key={fact.key} fact={fact} link={link(fact)} />
        ))}
      </ListGroup>
      {bio !== '' ? (
        <View style={{ gap: spacing[100] }}>
          <Text variant="titleSm" accessibilityRole="header">
            About
          </Text>
          <Text>{bio}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** A label in Geist Mono above its value; one element for screen readers, a link when it leads somewhere. */
function FactRow({ fact, link }: { fact: ProfileFact; link?: { onPress: () => void; hint: string } }) {
  const theme = useTheme();
  const { spacing, colors } = theme;
  const style = { gap: spacing[50], minHeight: theme.minTouchTarget, justifyContent: 'center' as const, paddingVertical: spacing[200], paddingHorizontal: spacing[300] };
  const content = (
    <>
      <Text variant="meta">{fact.label}</Text>
      <Text style={{ color: colors.neutralContent }}>{fact.value}</Text>
    </>
  );
  const label = `${fact.label}: ${fact.value}`;
  if (link === undefined) {
    return (
      <View accessible accessibilityLabel={label} style={style}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={label}
      accessibilityHint={link.hint}
      onPress={link.onPress}
      style={({ pressed }) => [style, { backgroundColor: pressed ? colors.gray[200] : 'transparent' }]}
    >
      {content}
    </Pressable>
  );
}
