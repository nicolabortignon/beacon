import type { User } from '@beacon/core';
import { Button, InlineAlert, ProgressCircle, Text, TextField, useTheme } from '@beacon/ui-native';
import { usePreventRemove, useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Alert, View, type ScrollView, type TextInput } from 'react-native';
import { StackScroll } from '@/components/Screen';
import { updateProfile } from '@/lib/accountsApi';
import { saveProfile } from '@/lib/forms';
import type { ErrorMessage } from '@/lib/messages';
import { useApi, useSession } from '@/lib/session';
import { deviceTimeZone } from '@/lib/time';
import {
  PROFILE_FIELDS,
  firstInvalidField,
  profileChanges,
  profileDraft,
  type FieldErrors,
  type ProfileDraft,
  type ProfileField,
} from '@/lib/validation';

/** Edit profile (`PATCH /users/me`). Pushed from the Me tab. */
export default function EditProfileScreen() {
  const { user, check, refresh } = useSession();
  const { spacing } = useTheme();
  if (user !== null) return <EditProfileForm key={user.id} user={user} />;
  return (
    <StackScroll>
      {check === 'unreachable' ? (
        <InlineAlert
          variant="notice"
          title="Can't reach the server"
          action={
            <Button variant="secondary" onPress={refresh}>
              Try again
            </Button>
          }
        >
          Your profile can be edited once Beacon can reach your organisation's server.
        </InlineAlert>
      ) : (
        <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
          <ProgressCircle label="Loading your profile" />
        </View>
      )}
    </StackScroll>
  );
}

function EditProfileForm({ user }: { user: User }) {
  const api = useApi();
  const { updateUser, signedIn } = useSession();
  const router = useRouter();
  const { spacing } = useTheme();
  const [draft, setDraft] = useState<ProfileDraft>(() => profileDraft(user));
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<ProfileField>>({});
  const [alert, setAlert] = useState<ErrorMessage | null>(null);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // The person is at Save, at the bottom of a form taller than the screen, when errors come back:
  // the first invalid field is focused and scrolled into view once the errors have rendered.
  const [reveal, setReveal] = useState<{ readonly field: ProfileField; readonly attempt: number } | null>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const inputs = useRef<Partial<Record<ProfileField, ComponentRef<typeof TextInput> | null>>>({});
  const deviceZone = deviceTimeZone();
  const dirty = Object.keys(profileChanges(user, draft)).length > 0;

  // Never holds the screen once the session has ended: signing out must always leave it.
  usePreventRemove(dirty && !saving && !leaving && signedIn, ({ repeat }) => {
    Alert.alert(
      'Discard your changes?',
      "Your profile changes haven't been saved.",
      [
        { text: 'Keep editing', style: 'cancel' },
        {
          text: 'Discard',
          style: 'destructive',
          onPress: () => {
            setLeaving(true);
            repeat();
          },
        },
      ],
      // Back closes it on Android and keeps editing.
      { cancelable: true },
    );
  });

  useEffect(() => {
    if (reveal === null) return;
    const input = inputs.current[reveal.field];
    if (input === null || input === undefined) return;
    input.focus();
    const scroll = scrollRef.current;
    const content = scroll?.getInnerViewRef();
    if (scroll === null || content === null || content === undefined) return;
    // Leaves room above the input for its label.
    input.measureLayout(content, (_x, y) => scroll.scrollTo({ y: Math.max(0, y - spacing[700]), animated: true }), () => undefined);
  }, [reveal, spacing]);

  // Go back once saved, after the render that lifts the unsaved-changes guard.
  useEffect(() => {
    if (leaving && !dirty) router.back();
  }, [leaving, dirty, router]);

  const change = (field: ProfileField) => (text: string) => {
    setDraft((current) => ({ ...current, [field]: text }));
    setFieldErrors(({ [field]: _cleared, ...rest }) => rest);
  };

  const submit = async () => {
    if (saving) return;
    setSaving(true);
    setAlert(null);
    const outcome = await saveProfile(user, draft, (changes) => updateProfile(api, changes));
    setSaving(false);
    switch (outcome.kind) {
      case 'unchanged':
        router.back();
        return;
      case 'saved':
        updateUser(outcome.user);
        setDraft(profileDraft(outcome.user));
        setLeaving(true);
        AccessibilityInfo.announceForAccessibilityWithOptions('Profile saved', { queue: true });
        return;
      case 'failed': {
        setFieldErrors(outcome.fieldErrors);
        setAlert(outcome.alert);
        const first = firstInvalidField(outcome.fieldErrors, PROFILE_FIELDS);
        if (first !== null) setReveal((previous) => ({ field: first, attempt: (previous?.attempt ?? 0) + 1 }));
        return;
      }
    }
  };

  const field = (name: ProfileField) => ({
    ref: (input: ComponentRef<typeof TextInput> | null) => {
      inputs.current[name] = input;
    },
    value: draft[name],
    onChangeText: change(name),
    errorMessage: fieldErrors[name],
  });

  return (
    <StackScroll scrollRef={scrollRef}>
      <View style={{ gap: spacing[400] }}>
        <TextField label="Name" description="Shown to everyone in your organisation." autoComplete="name" textContentType="name" {...field('displayName')} />
        <TextField label="Job title" textContentType="jobTitle" {...field('jobTitle')} />
        <TextField label="Department" {...field('department')} />
        <TextField label="Location" description="For example London office, or Remote." {...field('location')} />
        <TextField label="Pronouns" description="For example she/her, he/him or they/them." autoCapitalize="none" {...field('pronouns')} />
        <View style={{ gap: spacing[200] }}>
          <TextField
            label="Time zone"
            description="For example Europe/London. Colleagues see your local time."
            autoCapitalize="none"
            autoCorrect={false}
            {...field('timeZone')}
          />
          {deviceZone !== null && deviceZone !== draft.timeZone.trim() ? (
            <Button variant="secondary" fillStyle="outline" style={{ alignSelf: 'flex-start' }} onPress={() => change('timeZone')(deviceZone)}>
              {`Use ${deviceZone}`}
            </Button>
          ) : null}
        </View>
        <TextField label="About" description="A few lines about your work and interests." multiline {...field('bio')} />
        <View accessible accessibilityLabel={`Email: ${user.email}. Your email address can't be changed here.`} style={{ gap: spacing[50] }}>
          <Text variant="ui" tone="subdued">
            Email
          </Text>
          <Text>{user.email}</Text>
          <Text variant="meta">Your email address can't be changed here.</Text>
        </View>
      </View>
      {/* Next to Save, where the person is when it appears. */}
      {alert !== null ? (
        <InlineAlert variant="negative" title={alert.title}>
          {alert.detail}
        </InlineAlert>
      ) : null}
      <Button variant="accent" isPending={saving} disabled={!dirty} onPress={submit}>
        Save changes
      </Button>
    </StackScroll>
  );
}
