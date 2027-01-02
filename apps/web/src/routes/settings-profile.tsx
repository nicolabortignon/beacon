import type {ProfileUpdate, SessionResponse, User} from '@beacon/core';
import {
  Button,
  ComboBox,
  ComboBoxItem,
  Content,
  Form,
  InlineAlert,
  Link,
  TextArea,
  TextField
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useEffect, useRef, useState} from 'react';
import {focusFirstInvalid} from '../app/focusFirstInvalid';
import {PageLayout} from '../app/PageLayout';
import {accountsApi} from '../lib/accounts';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {personHref} from '../lib/links';
import {sessionQueryKey, useCurrentUser} from '../lib/session';
import {toast} from '../lib/toast';
import {required} from '../lib/validation';
import {ProfilePhotoSection} from '../people/ProfilePhotoSection';

const EDITABLE = [
  'displayName',
  'jobTitle',
  'department',
  'location',
  'pronouns',
  'timeZone',
  'bio'
] as const satisfies readonly (keyof ProfileUpdate)[];

type Editable = (typeof EDITABLE)[number];
type Values = Record<Editable, string>;

/** Every IANA time zone the browser knows, e.g. "Europe/London" shown as "Europe/London". */
const TIME_ZONES = Intl.supportedValuesOf('timeZone').map(zone => ({
  id: zone,
  label: zone.replaceAll('_', ' ')
}));

function valuesOf(user: User): Values {
  return Object.fromEntries(EDITABLE.map(field => [field, user[field] ?? ''])) as Values;
}

/** The fields that differ from what's saved. Cleared optional fields are sent as null. */
function changesBetween(user: User, values: Values): ProfileUpdate {
  const changes: Record<string, string | null> = {};
  for (const field of EDITABLE) {
    const trimmed = values[field].trim();
    const next = field === 'displayName' ? trimmed : trimmed || null;
    if (next !== user[field]) changes[field] = next;
  }
  return changes as ProfileUpdate;
}

/** Edit how you appear in the directory and on your profile. */
export function ProfileSettingsPage() {
  const user = useCurrentUser();
  return (
    <PageLayout
      title="Edit profile"
      description="Colleagues see these details in the directory and on your profile."
      width="form"
      actions={
        user && (
          <Link href={personHref(user.id)} isStandalone>
            View your profile
          </Link>
        )
      }>
      {user && <ProfilePhotoSection user={user} />}
      {user && <ProfileForm user={user} />}
    </PageLayout>
  );
}

function ProfileForm({user}: {user: User}) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState(() => valuesOf(user));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);

  // Server errors on fields: focus the first one, so its message is read out.
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (Object.keys(fieldErrors).length > 0) focusFirstInvalid(fields.current);
  }, [fieldErrors]);

  const save = useMutation({
    mutationFn: (changes: ProfileUpdate) => accountsApi.updateProfile(changes),
    onSuccess: saved => {
      queryClient.setQueryData<SessionResponse>(sessionQueryKey, session =>
        session ? {...session, user: saved} : session
      );
      void queryClient.invalidateQueries({queryKey: ['users']});
      toast('positive', 'Profile saved.');
    },
    onError: error => {
      const problem = problemOf(error);
      const errors = problem?.code === 'validation_failed' ? problem.fieldErrorsIn(EDITABLE) : {};
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
      } else {
        setFailure(previous => ({id: (previous?.id ?? 0) + 1, message: errorMessage(error)}));
      }
    }
  });

  function update(field: Editable) {
    return (value: string) => {
      setValues(previous => ({...previous, [field]: value}));
      setFieldErrors(({[field]: _cleared, ...rest}) => rest);
    };
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    const changes = changesBetween(user, values);
    if (Object.keys(changes).length === 0) {
      toast('positive', 'Profile saved.');
      return;
    }
    save.mutate(changes);
  }

  return (
    <div
      ref={fields}
      className={style({display: 'flex', flexDirection: 'column', gap: 24})}>
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>{`Your profile wasn’t saved. ${failure.message}`}</Content>
        </InlineAlert>
      )}
      <Form onSubmit={submit} validationErrors={fieldErrors}>
        <TextField
          label="Name"
          name="displayName"
          autoComplete="name"
          isRequired
          value={values.displayName}
          onChange={update('displayName')}
          validate={required('Enter your name.')}
        />
        <TextField
          label="Job title"
          name="jobTitle"
          autoComplete="organization-title"
          value={values.jobTitle}
          onChange={update('jobTitle')}
        />
        <TextField
          label="Department"
          name="department"
          value={values.department}
          onChange={update('department')}
        />
        <TextField
          label="Location"
          name="location"
          description="Your office or city."
          value={values.location}
          onChange={update('location')}
        />
        <TextField
          label="Pronouns"
          name="pronouns"
          description="For example, she/her or they/them."
          value={values.pronouns}
          onChange={update('pronouns')}
        />
        <ComboBox
          label="Time zone"
          name="timeZone"
          description="Colleagues see your local time on your profile."
          defaultItems={TIME_ZONES}
          selectedKey={values.timeZone || null}
          onSelectionChange={key => update('timeZone')(typeof key === 'string' ? key : '')}>
          {zone => <ComboBoxItem id={zone.id}>{zone.label}</ComboBoxItem>}
        </ComboBox>
        <TextArea
          label="About you"
          name="bio"
          description="A few lines about your work, and what colleagues can ask you about."
          value={values.bio}
          onChange={update('bio')}
        />
        <Button type="submit" variant="accent" isPending={save.isPending}>
          Save changes
        </Button>
      </Form>
    </div>
  );
}
