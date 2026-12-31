import {GROUP_LIMITS, type GroupPosting, type GroupPrivacy} from '@beacon/core';
import {Radio, RadioGroup, TextArea, TextField} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {POSTING_LABELS, PRIVACY_DESCRIPTIONS, PRIVACY_LABELS} from './privacy';

export interface GroupFormValues {
  name: string;
  description: string;
  privacy: GroupPrivacy;
  posting: GroupPosting;
}

/** The fields a group form can show errors on, by the server's field names. */
export const GROUP_FIELDS = ['name', 'description', 'privacy', 'posting'] as const;

const PRIVACIES: GroupPrivacy[] = ['open', 'closed', 'secret'];

export function nameError(value: string): string | null {
  const name = value.trim();
  if (name === '') return 'Enter a name for the group.';
  if ([...name].length > GROUP_LIMITS.nameMaxLength) {
    return `Use ${GROUP_LIMITS.nameMaxLength} characters or fewer.`;
  }
  return null;
}

export function descriptionError(value: string): string | null {
  return [...value.trim()].length > GROUP_LIMITS.descriptionMaxLength
    ? `Use ${GROUP_LIMITS.descriptionMaxLength.toLocaleString('en-GB')} characters or fewer.`
    : null;
}

/**
 * The fields shared by creating a group and its settings. Goes inside a Form, which shows the
 * server's field errors. `privacyNote` replaces the privacy choice when it can't change (the
 * company group is always open).
 */
export function GroupFormFields({
  values,
  onChange,
  privacyNote,
  privacyDescription
}: {
  values: GroupFormValues;
  onChange: (values: GroupFormValues) => void;
  privacyNote?: string;
  privacyDescription?: string;
}) {
  return (
    <>
      <TextField
        label="Name"
        name="name"
        isRequired
        value={values.name}
        onChange={name => onChange({...values, name})}
        validate={nameError}
      />
      <TextArea
        label="Description"
        name="description"
        description="What the group is for. Shown on its About tab."
        value={values.description}
        onChange={description => onChange({...values, description})}
        validate={descriptionError}
      />
      {privacyNote ? (
        <p className={style({font: 'body', color: 'body', margin: 0})}>{privacyNote}</p>
      ) : (
        <RadioGroup
          label="Privacy"
          name="privacy"
          description={privacyDescription}
          isRequired
          value={values.privacy}
          onChange={privacy => onChange({...values, privacy: privacy as GroupPrivacy})}>
          {PRIVACIES.map(privacy => (
            <Radio key={privacy} value={privacy}>
              {`${PRIVACY_LABELS[privacy]}: ${PRIVACY_DESCRIPTIONS[privacy]}`}
            </Radio>
          ))}
        </RadioGroup>
      )}
      <RadioGroup
        label="Who can post"
        name="posting"
        value={values.posting}
        onChange={posting => onChange({...values, posting: posting as GroupPosting})}>
        <Radio value="members">{POSTING_LABELS.members}</Radio>
        <Radio value="admins">{POSTING_LABELS.admins}</Radio>
      </RadioGroup>
    </>
  );
}
