// The create and edit group form: name, description, privacy and who can post. The screens decide
// what Save does; this keeps the fields, their errors and the unsaved-changes guard.

import type { Group, GroupPosting, GroupPrivacy } from '@beacon/core';
import { Button, InlineAlert, RadioGroup, TextField, useTheme, type RadioGroupOption } from '@beacon/ui-native';
import { usePreventRemove } from 'expo-router';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { StackScroll } from '@/components/Screen';
import type { ApiError } from '@/lib/api';
import { formFailure } from '@/lib/forms';
import { GROUP_FIELDS, privacyNote, validateGroup, type GroupDraft, type GroupField } from '@/lib/groupForm';
import { POSTING_OPTIONS, PRIVACY_OPTIONS, postingDescription, postingLabel, privacyDescription, privacyLabel } from '@/lib/groups';
import type { ErrorMessage } from '@/lib/messages';
import { useSession } from '@/lib/session';
import { hasErrors, type FieldErrors } from '@/lib/validation';

export interface GroupFormProps {
  initial: GroupDraft;
  /** When editing: decides which privacy changes the server would refuse. */
  group?: Group;
  submitLabel: string;
  /** Sends the draft; resolves to an error, or null once saved (the screen then navigates). */
  onSubmit: (draft: GroupDraft) => Promise<ApiError | null>;
  /** True once saved, so leaving isn't held by the unsaved-changes guard. */
  saved: boolean;
}

export function GroupForm({ initial, group, submitLabel, onSubmit, saved }: GroupFormProps) {
  const { spacing } = useTheme();
  const { signedIn } = useSession();
  const [draft, setDraft] = useState<GroupDraft>(initial);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<GroupField>>({});
  const [alert, setAlert] = useState<ErrorMessage | null>(null);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const dirty =
    draft.name.trim() !== initial.name.trim() ||
    draft.description.trim() !== initial.description.trim() ||
    draft.privacy !== initial.privacy ||
    draft.posting !== initial.posting;

  // Never holds the screen once the session has ended: signing out must always leave it.
  usePreventRemove(dirty && !saving && !saved && !leaving && signedIn, ({ repeat }) => {
    Alert.alert(
      'Discard your changes?',
      'The group hasn’t been saved.',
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

  const set = <K extends keyof GroupDraft>(field: K, value: GroupDraft[K]) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setFieldErrors(({ [field]: _cleared, ...rest }) => rest);
  };

  const submit = async () => {
    if (saving) return;
    const errors = validateGroup(draft);
    setFieldErrors(errors);
    setAlert(null);
    if (hasErrors(errors)) return;
    setSaving(true);
    const error = await onSubmit(draft);
    setSaving(false);
    if (error === null || error.kind === 'aborted') return;
    const failure = formFailure(error, GROUP_FIELDS);
    setFieldErrors(failure.fieldErrors);
    setAlert(failure.alert);
  };

  // A privacy the server would refuse stays listed, greyed out, with the reason in place of its description.
  const privacyOptions: RadioGroupOption<GroupPrivacy>[] = PRIVACY_OPTIONS.map((privacy) => {
    const disabledReason = group?.isCompany === true && privacy !== group.privacy ? 'The company-wide group stays open.' : undefined;
    return {
      value: privacy,
      label: privacyLabel(privacy),
      description: disabledReason ?? privacyDescription(privacy),
      disabled: disabledReason !== undefined,
    };
  });
  const note = privacyNote(group, draft.privacy);
  const postingOptions: RadioGroupOption<GroupPosting>[] = POSTING_OPTIONS.map((posting) => ({
    value: posting,
    label: postingLabel(posting),
    description: postingDescription(posting),
  }));

  return (
    <StackScroll>
      <View style={{ gap: spacing[400] }}>
        <TextField
          label="Name"
          description="Up to 80 characters."
          value={draft.name}
          onChangeText={(text) => set('name', text)}
          errorMessage={fieldErrors.name}
          autoCapitalize="words"
          returnKeyType="next"
        />
        <TextField
          label="Description"
          description="Optional. What the group is for, in up to 1,000 characters."
          value={draft.description}
          onChangeText={(text) => set('description', text)}
          errorMessage={fieldErrors.description}
          multiline
        />
        <View style={{ gap: spacing[200] }}>
          <RadioGroup label="Privacy" options={privacyOptions} value={draft.privacy} onChange={(privacy) => set('privacy', privacy)} />
          {note !== null ? <InlineAlert variant="notice" title="This group has had posts">{note}</InlineAlert> : null}
        </View>
        <RadioGroup label="Who can post" options={postingOptions} value={draft.posting} onChange={(posting) => set('posting', posting)} />
      </View>
      {/* Next to the button, where the person is when it appears. */}
      {alert !== null ? (
        <InlineAlert variant="negative" title={alert.title}>
          {alert.detail}
        </InlineAlert>
      ) : null}
      <Button variant="accent" isPending={saving} disabled={group !== undefined && !dirty} onPress={submit}>
        {submitLabel}
      </Button>
    </StackScroll>
  );
}
