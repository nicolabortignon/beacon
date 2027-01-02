import type {Session} from '@beacon/core';
import {
  AlertDialog,
  Badge,
  Button,
  ButtonGroup,
  Content,
  DialogTrigger,
  Heading,
  IllustratedMessage,
  ProgressCircle
} from '@react-spectrum/s2';
import DeviceDesktopIcon from '@react-spectrum/s2/icons/DeviceDesktop';
import DevicePhoneIcon from '@react-spectrum/s2/icons/DevicePhone';
import {iconStyle, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {queryOptions, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useRef} from 'react';
import {PageLayout, PageSection} from '../app/PageLayout';
import {accountsApi} from '../lib/accounts';
import {describeDevice} from '../lib/device';
import {errorMessage} from '../lib/errors';
import {formatDate, formatLastActive, plural} from '../lib/format';
import {toast, tryAgain} from '../lib/toast';
import {useSignOut} from '../lib/useSignOut';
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

/** Where you're signed in, with ways to sign out of other devices or this one. */
export function SecuritySettingsPage() {
  const signOut = useSignOut();
  const devicesHeading = useRef<HTMLHeadingElement>(null);
  return (
    <PageLayout
      title="Security"
      width="form"
      description={
        'These are the devices signed in to your account. If you don’t recognise one, sign it ' +
        'out.'
      }
      actions={
        <Button variant="secondary" onPress={() => signOut.mutate()} isPending={signOut.isPending}>
          Sign out of this device
        </Button>
      }>
      <PageSection heading="Signed-in devices" headingRef={devicesHeading}>
        {/* Signing a device out removes its row, and the button that had focus with it. */}
        <SessionList onSignedOut={() => devicesHeading.current?.focus()} />
      </PageSection>
    </PageLayout>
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
