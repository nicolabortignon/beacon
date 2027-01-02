import type {ChangePasswordRequest, Session} from '@beacon/core';
import {
  AlertDialog,
  Badge,
  Button,
  ButtonGroup,
  Content,
  DialogTrigger,
  Form,
  Heading,
  IllustratedMessage,
  InlineAlert,
  ProgressCircle,
  TextField
} from '@react-spectrum/s2';
import DeviceDesktopIcon from '@react-spectrum/s2/icons/DeviceDesktop';
import DevicePhoneIcon from '@react-spectrum/s2/icons/DevicePhone';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {queryOptions, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useEffect, useRef, useState} from 'react';
import {focusFirstInvalid} from '../app/focusFirstInvalid';
import {PageLayout, PageSection} from '../app/PageLayout';
import {accountsApi} from '../lib/accounts';
import {describeDevice} from '../lib/device';
import {errorMessage} from '../lib/errors';
import {formatDate, formatLastActive, plural} from '../lib/format';
import {problemOf} from '../lib/http';
import {useCurrentUser} from '../lib/session';
import {toast, tryAgain} from '../lib/toast';
import {useSignOut} from '../lib/useSignOut';
import {
  confirmPasswordError,
  newPasswordError,
  PASSWORD_RULES,
  required,
  weakPasswordMessage
} from '../lib/validation';
import {metaFont} from '../ui/meta' with {type: 'macro'};

export const sessionsQuery = queryOptions({
  queryKey: ['me', 'sessions'],
  queryFn: ({signal}) => accountsApi.sessions(signal),
  // This device first, then the most recently active.
  select: ({items}) =>
    [...items].sort(
      (a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt.localeCompare(a.lastSeenAt)
    )
});

const list = style({
  listStyleType: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  borderRadius: 'lg',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200'
});

const row = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 16,
  padding: 16,
  borderTopWidth: {default: 1, ':first-child': 0},
  borderTopStyle: 'solid',
  borderColor: 'gray-200'
});

const deviceName = style({font: 'title', color: 'heading', margin: 0});

// Metadata: Geist Mono at a fixed 12px.
const metadata = style({
  ...metaFont(),
  color: 'gray-700',
  margin: 0,
  marginTop: 4
});

const icon = iconStyle({size: 'L', color: 'neutral'});

/**
 * Your password (change it), and where you're signed in, with ways to sign out of other devices
 * or this one.
 */
export function SecuritySettingsPage() {
  const signOut = useSignOut();
  const devicesHeading = useRef<HTMLHeadingElement>(null);
  return (
    <PageLayout
      title="Security"
      width="form"
      description={
        'Your password, and the devices signed in to your account. If you don’t recognise a ' +
        'device, sign it out.'
      }
      actions={
        <Button variant="secondary" onPress={() => signOut.mutate()} isPending={signOut.isPending}>
          Sign out of this device
        </Button>
      }>
      <PageSection heading="Password">
        <PasswordForm />
      </PageSection>
      <PageSection heading="Signed-in devices" headingRef={devicesHeading}>
        {/* Signing a device out removes its row, and the button that had focus with it. */}
        <SessionList onSignedOut={() => devicesHeading.current?.focus()} />
      </PageSection>
    </PageLayout>
  );
}

/**
 * Changing your password (Hadar): the current one, then the new one twice. The server ends every
 * other session and gives this one a new cookie, so the page carries on signed in.
 */
function PasswordForm() {
  const queryClient = useQueryClient();
  const email = useCurrentUser()?.email;
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);

  // Errors on fields, the server's and the confirmation's: focus the first one, so its message
  // is read out.
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (Object.keys(fieldErrors).length > 0) focusFirstInvalid(fields.current);
  }, [fieldErrors]);

  const change = useMutation({
    mutationFn: (request: ChangePasswordRequest) => accountsApi.changePassword(request),
    onSuccess: ({sessionsEnded}) => {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmation('');
      toast(
        'positive',
        sessionsEnded > 0 ? 'Password changed. Other devices were signed out.' : 'Password changed.'
      );
      void queryClient.invalidateQueries({queryKey: sessionsQuery.queryKey});
    },
    onError: error => {
      const problem = problemOf(error);
      const errors =
        problem?.code === 'weak_password'
          ? {newPassword: weakPasswordMessage(problem)}
          : problem?.code === 'validation_failed'
            ? problem.fieldErrorsIn(['currentPassword', 'newPassword'])
            : {};
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
      } else {
        setFailure(previous => ({id: (previous?.id ?? 0) + 1, message: errorMessage(error)}));
      }
    }
  });

  function update(
    field: 'currentPassword' | 'newPassword' | 'confirmPassword',
    set: (value: string) => void
  ) {
    return (value: string) => {
      set(value);
      setFieldErrors(({[field]: _cleared, ...rest}) => rest);
    };
  }

  // The form is always handled here: if the browser sent it, the passwords would end up in the
  // URL.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    // Whether the two match is checked here, when the form is sent (playbook §4.1), rather than
    // by the field's `validate`, which React Aria shows as soon as the field loses focus: the
    // message then appeared as someone pressed Change password, pushed the button down from
    // under the pointer, and the click was lost, focus staying on the button.
    const mismatch = confirmPasswordError(confirmation, newPassword);
    if (mismatch) {
      setFieldErrors(errors => ({...errors, confirmPassword: mismatch}));
      return;
    }
    change.mutate({currentPassword, newPassword});
  }

  return (
    <div
      ref={fields}
      className={style({display: 'flex', flexDirection: 'column', gap: 24})}>
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>{`Your password wasn’t changed. ${failure.message}`}</Content>
        </InlineAlert>
      )}
      <Form onSubmit={submit} validationErrors={fieldErrors}>
        {/* Read-only, and marked as the username so password managers update the password saved
            for this account. */}
        <TextField
          label="Email"
          name="email"
          type="email"
          autoComplete="username"
          isReadOnly
          value={email ?? ''}
        />
        <TextField
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          isRequired
          value={currentPassword}
          onChange={update('currentPassword', setCurrentPassword)}
          validate={required('Enter your current password.')}
        />
        <TextField
          label="New password"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          isRequired
          description={PASSWORD_RULES}
          value={newPassword}
          onChange={update('newPassword', setNewPassword)}
          validate={value =>
            value === '' ? 'Enter a new password.' : newPasswordError(value, email)
          }
        />
        <TextField
          label="Confirm new password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          isRequired
          value={confirmation}
          onChange={update('confirmPassword', setConfirmation)}
          validate={required('Enter the new password again.')}
        />
        <Button type="submit" variant="accent" isPending={change.isPending}>
          Change password
        </Button>
      </Form>
    </div>
  );
}

function SessionList({onSignedOut}: {onSignedOut: () => void}) {
  const queryClient = useQueryClient();
  const sessions = useQuery(sessionsQuery);

  const revokeOthers = useMutation({
    mutationFn: accountsApi.revokeOtherSessions,
    onSuccess: ({revoked}) => {
      onSignedOut();
      toast('positive', `Signed out of ${plural(revoked, 'other device', 'other devices')}.`);
    },
    onError: error =>
      toast(
        'negative',
        `Other devices weren’t signed out. ${errorMessage(error)}`,
        tryAgain(error, () => revokeOthers.mutate())
      ),
    onSettled: () => queryClient.invalidateQueries({queryKey: sessionsQuery.queryKey})
  });

  if (sessions.isPending) return <ProgressCircle isIndeterminate aria-label="Loading devices" />;
  if (sessions.isError) {
    return (
      <IllustratedMessage>
        <Heading>Your devices couldn’t be loaded</Heading>
        <Content>{errorMessage(sessions.error)}</Content>
        <ButtonGroup>
          <Button variant="secondary" onPress={() => void sessions.refetch()}>
            Try again
          </Button>
        </ButtonGroup>
      </IllustratedMessage>
    );
  }

  const others = sessions.data.filter(session => !session.current);
  return (
    <>
      <ul className={list} aria-label="Signed-in devices">
        {sessions.data.map(session => (
          <SessionRow key={session.id} session={session} onSignedOut={onSignedOut} />
        ))}
      </ul>
      {others.length > 0 && (
        <div>
          <DialogTrigger>
            <Button variant="secondary" isPending={revokeOthers.isPending}>
              Sign out of other devices
            </Button>
            <AlertDialog
              title={`Sign out of ${plural(others.length, 'other device', 'other devices')}?`}
              variant="destructive"
              primaryActionLabel="Sign out"
              cancelLabel="Cancel"
              onPrimaryAction={() => revokeOthers.mutate()}>
              Everywhere except this device will need to sign in again.
            </AlertDialog>
          </DialogTrigger>
        </div>
      )}
    </>
  );
}

function SessionRow({session, onSignedOut}: {session: Session; onSignedOut: () => void}) {
  const queryClient = useQueryClient();
  const device = describeDevice(session);
  const revoke = useMutation({
    mutationFn: () => accountsApi.revokeSession(session.id),
    onSuccess: () => {
      onSignedOut();
      toast('positive', `Signed out of ${device}.`);
    },
    onError: error =>
      toast(
        'negative',
        `${device} wasn’t signed out. ${errorMessage(error)}`,
        tryAgain(error, () => revoke.mutate())
      ),
    onSettled: () => queryClient.invalidateQueries({queryKey: sessionsQuery.queryKey})
  });
  const Icon = session.client === 'mobile' ? DevicePhoneIcon : DeviceDesktopIcon;
  const details = [
    session.current ? 'Active now' : formatLastActive(session.lastSeenAt),
    session.ip,
    `Signed in ${formatDate(session.createdAt)}`
  ].filter(Boolean);
  return (
    <li className={row}>
      <Icon styles={icon} />
      <div className={style({flexGrow: 1, minWidth: 0})}>
        <div className={style({display: 'flex', alignItems: 'center', gap: 8})}>
          <p className={deviceName}>{device}</p>
          {session.current && (
            <Badge variant="neutral" fillStyle="subtle" size="M">
              This device
            </Badge>
          )}
        </div>
        <p className={metadata}>{details.join(' · ')}</p>
      </div>
      {!session.current && (
        <Button
          variant="secondary"
          onPress={() => revoke.mutate()}
          isPending={revoke.isPending}
          aria-label={`Sign out of ${device}`}>
          Sign out
        </Button>
      )}
    </li>
  );
}
