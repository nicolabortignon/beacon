// "Make an announcement…" from a post's action sheet (`POST /announcements`): a title and whether to
// ask everyone to acknowledge it. Once published, its report opens in this screen's place. Offered
// on the reader's own posts in the company group when the server says they may publish (see
// mayPublishAnnouncement); the server decides again, and the form says why when it refuses.

import { ANNOUNCEMENT_LIMITS, type Announcement } from '@beacon/core';
import { Button, InlineAlert, Switch, Text, TextField, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Alert, View, type TextInput } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { StackScroll } from '@/components/Screen';
import {
  NEW_ANNOUNCEMENT_DRAFT,
  acknowledgementChoiceDescription,
  announcementsStore,
  publishFailure,
  publishRequest,
  validatePublish,
  type PublishDraft,
  type PublishField,
} from '@/lib/announcements';
import { publishAnnouncement } from '@/lib/announcementsApi';
import { endsSession } from '@/lib/api';
import type { ErrorMessage } from '@/lib/messages';
import { useApi, useSession } from '@/lib/session';
import { hasErrors, type FieldErrors } from '@/lib/validation';

export default function NewAnnouncementScreen() {
  const { postId } = useLocalSearchParams<{ postId?: string }>();
  const { spacing } = useTheme();
  if (postId === undefined || postId === '') {
    return (
      <StackScroll>
        <View style={{ minHeight: 320, paddingTop: spacing[400] }}>
          <EmptyState icon="pin" title="This post isn’t available" description="Open the menu on one of your posts in the company group and choose “Make an announcement”." />
        </View>
      </StackScroll>
    );
  }
  return <PublishForm postId={postId} />;
}

function PublishForm({ postId }: { postId: string }) {
  const api = useApi();
  const router = useRouter();
  const theme = useTheme();
  const { colors, spacing } = theme;
  const { signedIn } = useSession();
  const [draft, setDraft] = useState<PublishDraft>(NEW_ANNOUNCEMENT_DRAFT);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<PublishField>>({});
  // Keyed, so the same refusal twice in a row is read out again.
  const [alert, setAlert] = useState<{ readonly message: ErrorMessage; readonly key: number } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState<Announcement | null>(null);
  const [leaving, setLeaving] = useState(false);
  const titleField = useRef<ComponentRef<typeof TextInput>>(null);

  // Its report opens once it's published, after the render that lifts the unsaved-changes guard.
  useEffect(() => {
    if (published !== null) router.replace({ pathname: '/announcements/[id]', params: { id: published.id } });
  }, [published, router]);

  // Never holds the screen once the session has ended: signing out must always leave it.
  usePreventRemove(draft.title.trim() !== '' && !publishing && published === null && !leaving && signedIn, ({ repeat }) => {
    Alert.alert(
      'Discard this announcement?',
      'It hasn’t been published.',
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

  const submit = async () => {
    if (publishing) return;
    const errors = validatePublish(draft);
    setFieldErrors(errors);
    setAlert(null);
    if (hasErrors(errors)) {
      titleField.current?.focus();
      return;
    }
    setPublishing(true);
    const result = await publishAnnouncement(api, publishRequest(postId, draft));
    setPublishing(false);
    if (result.ok) {
      // The post menu needs the company group; publishing makes Home check its announcements again.
      announcementsStore.learnCompanyGroup(result.data.group.id);
      announcementsStore.invalidate();
      AccessibilityInfo.announceForAccessibilityWithOptions('Announcement published.', { queue: true });
      // Left meanwhile: it's published, and the reader stays where they went.
      setPublished(result.data);
      return;
    }
    // Sign-in is already showing once the session has ended.
    if (result.error.kind === 'aborted' || endsSession(result.error)) return;
    const failure = publishFailure(result.error);
    setFieldErrors(failure.fieldErrors);
    if (failure.fieldErrors.title !== undefined) titleField.current?.focus();
    setAlert((previous) => (failure.alert === null ? null : { message: failure.alert, key: (previous?.key ?? 0) + 1 }));
  };

  return (
    <StackScroll>
      <Text>It will be pinned at the top of everyone’s home feed until they acknowledge it, or dismiss it if you don’t ask them to acknowledge.</Text>
      <View style={{ gap: spacing[400] }}>
        <TextField
          ref={titleField}
          label="Title"
          description={`One line, up to ${ANNOUNCEMENT_LIMITS.titleMaxLength} characters, shown on the banner.`}
          value={draft.title}
          onChangeText={(title) => {
            setDraft((current) => ({ ...current, title }));
            setFieldErrors({});
          }}
          errorMessage={fieldErrors.title}
          autoFocus
          autoCapitalize="sentences"
          returnKeyType="done"
          onSubmitEditing={() => void submit()}
        />
        <View style={{ gap: spacing[100] }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200], minHeight: theme.minTouchTarget }}>
            <Text variant="ui" style={{ flex: 1, color: colors.neutralContent }} accessibilityElementsHidden importantForAccessibility="no">
              Ask everyone to acknowledge
            </Text>
            <Switch
              value={draft.requiresAcknowledgement}
              onValueChange={(requiresAcknowledgement) => setDraft((current) => ({ ...current, requiresAcknowledgement }))}
              accessibilityLabel="Ask everyone to acknowledge"
              accessibilityHint={acknowledgementChoiceDescription(draft.requiresAcknowledgement)}
            />
          </View>
          <Text variant="meta">{acknowledgementChoiceDescription(draft.requiresAcknowledgement)}</Text>
        </View>
      </View>
      {/* Next to the button, where the person is when it appears. */}
      {alert !== null ? (
        <InlineAlert variant="negative" title={alert.message.title} announceKey={alert.key}>
          {alert.message.detail}
        </InlineAlert>
      ) : null}
      <Button variant="accent" isPending={publishing} onPress={() => void submit()}>
        Publish
      </Button>
    </StackScroll>
  );
}
