// A person's profile, shared by the Me tab and the People directory.

import type { User } from '@beacon/core';
import { Badge, ListGroup, Text, useTheme } from '@beacon/ui-native';
import { Linking, Pressable, View } from 'react-native';
import { PersonAvatar } from '@/components/PersonAvatar';
import { jobLine, profileFacts, roleLabel, type ProfileFact } from '@/lib/profile';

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
  user: Pick<User, 'email' | 'pronouns' | 'location' | 'timeZone' | 'bio' | 'displayName'>;
  /** Lets the email open the mail app; off on the person's own profile. */
  linkEmail?: boolean;
}

/** Contact details and facts, then the bio. */
export function ProfileFacts({ user, linkEmail = false }: ProfileFactsProps) {
  const { spacing } = useTheme();
  const facts = profileFacts(user, Date.now());
  const bio = user.bio?.trim() ?? '';
  return (
    <View style={{ gap: spacing[500] }}>
      <ListGroup title="Contact and details">
        {facts.map((fact) => (
          <FactRow
            key={fact.key}
            fact={fact}
            onPress={linkEmail && fact.key === 'email' ? () => Linking.openURL(`mailto:${fact.value}`).catch(() => undefined) : undefined}
            hint={`Writes an email to ${user.displayName}`}
          />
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

/** A label in Geist Mono above its value; one element for screen readers. */
function FactRow({ fact, onPress, hint }: { fact: ProfileFact; onPress?: () => void; hint: string }) {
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
  if (onPress === undefined) {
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
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => [style, { backgroundColor: pressed ? colors.gray[200] : 'transparent' }]}
    >
      {content}
    </Pressable>
  );
}
