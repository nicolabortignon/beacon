import type { Session } from '@beacon/core';
import { Badge, Button, InlineAlert, ListGroup, ListItem, ProgressCircle, Text, useShowToast, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { Icon } from '@/components/Icon';
import { StackScroll } from '@/components/Screen';
import { listSessions, revokeOtherSessions, revokeSession } from '@/lib/accountsApi';
import { describeDevice, lastActiveLabel, revokedOthersMessage, signOutLabel, signedInLabel, sortSessions } from '@/lib/devices';
import { apiErrorMessage, type ErrorMessage } from '@/lib/messages';
import { useApi } from '@/lib/session';
import { useShowFailure } from '@/lib/toast';

type DevicesState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly sessions: readonly Session[] }
  | { readonly status: 'error'; readonly message: ErrorMessage };

/**
 * "Signed-in devices" (the web app's /settings/security): Change password, then every session on
 * the account, with sign out for one device or all the others. Pushed from the Me tab.
 */
export default function SignedInDevicesScreen() {
  const api = useApi();
  const router = useRouter();
  const { spacing, colors } = useTheme();
  // Results and failures show as toasts, seen wherever the list is scrolled to.
  const showToast = useShowToast();
  const showFailure = useShowFailure();
  const [state, setState] = useState<DevicesState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [revoking, setRevoking] = useState<ReadonlySet<string>>(new Set());
  const [revokingOthers, setRevokingOthers] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await listSessions(api, signal);
      if (result.ok) setState({ status: 'loaded', sessions: sortSessions(result.data.items) });
      else if (result.error.kind !== 'aborted') setState({ status: 'error', message: apiErrorMessage(result.error) });
    },
    [api],
  );

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const removeSessions = (keep: (session: Session) => boolean) =>
    setState((current) => (current.status === 'loaded' ? { ...current, sessions: current.sessions.filter(keep) } : current));

  const revoke = async (session: Session) => {
    const { name } = describeDevice(session.userAgent, session.client);
    setRevoking((current) => new Set(current).add(session.id));
    const result = await revokeSession(api, session.id);
    setRevoking((current) => {
      const next = new Set(current);
      next.delete(session.id);
      return next;
    });
    // Already gone (expired or revoked elsewhere) counts as done.
    if (result.ok || (result.error.kind === 'http' && result.error.status === 404)) {
      removeSessions((other) => other.id !== session.id);
      showToast('positive', `Signed out of ${name}.`);
    } else {
      showFailure(`${name} wasn’t signed out`, result.error, () => revoke(session));
    }
  };

  const revokeOthers = async () => {
    setRevokingOthers(true);
    const result = await revokeOtherSessions(api);
    setRevokingOthers(false);
    if (!result.ok) {
      showFailure('Other devices weren’t signed out', result.error, revokeOthers);
      return;
    }
    removeSessions((session) => session.current);
    showToast('positive', revokedOthersMessage(result.data.revoked));
  };

  // Signing out of several devices at once is confirmed first.
  const confirmRevokeOthers = () =>
    Alert.alert(
      'Sign out of all other devices?',
      "You'll stay signed in on this device.",
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign out', style: 'destructive', onPress: revokeOthers },
      ],
      { cancelable: true },
    );

  const now = Date.now();
  const hasOthers = state.status === 'loaded' && state.sessions.some((session) => !session.current);

  return (
    <StackScroll refreshing={refreshing} onRefresh={refresh}>
      <ListGroup>
        <ListItem
          title="Change password"
          leading={<Icon name="lock" color={colors.neutralContent} />}
          chevron
          onPress={() => router.push('/settings/password')}
          accessibilityHint="Opens a form to change your password"
        />
      </ListGroup>
      <Text tone="subdued">These devices are signed in to your account. If you don't recognise one, sign out of it.</Text>
      {state.status === 'loading' ? (
        <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
          <ProgressCircle label="Loading signed-in devices" />
        </View>
      ) : null}
      {state.status === 'error' ? (
        <InlineAlert
          variant="notice"
          title={state.message.title}
          action={
            <Button variant="secondary" onPress={refresh}>
              Try again
            </Button>
          }
        >
          {state.message.detail}
        </InlineAlert>
      ) : null}
      {state.status === 'loaded' ? (
        <View style={{ gap: spacing[400] }}>
          <ListGroup>
            {state.sessions.map((session) => (
              <DeviceRow
                key={session.id}
                session={session}
                now={now}
                busy={revoking.has(session.id)}
                onRevoke={() => revoke(session)}
              />
            ))}
          </ListGroup>
          {hasOthers ? (
            <Button variant="negative" fillStyle="outline" isPending={revokingOthers} onPress={confirmRevokeOthers}>
              Sign out of all other devices
            </Button>
          ) : (
            <Text variant="meta">No other devices are signed in.</Text>
          )}
        </View>
      ) : null}
    </StackScroll>
  );
}

function DeviceRow({ session, now, busy, onRevoke }: { session: Session; now: number; busy: boolean; onRevoke: () => void }) {
  const { colors } = useTheme();
  const device = describeDevice(session.userAgent, session.client);
  const activity = session.ip !== null && session.ip !== '' ? `${lastActiveLabel(session, now)} · ${session.ip}` : lastActiveLabel(session, now);
  const meta = [device.detail, activity, signedInLabel(session)];
  return (
    <ListItem
      title={device.name}
      strong
      meta={meta}
      leading={<Icon name={session.client === 'mobile' ? 'devices' : 'computer'} color={colors.neutralContent} />}
      accessibilityLabel={[device.name, session.current ? 'this device' : null, ...meta].filter((part) => part !== null).join(', ')}
      trailing={
        session.current ? (
          // Already part of the row's spoken label.
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Badge>This device</Badge>
          </View>
        ) : (
          <Button
            variant="secondary"
            fillStyle="outline"
            isPending={busy}
            onPress={onRevoke}
            accessibilityLabel={signOutLabel(session, now)}
            style={{ alignSelf: 'center' }}
          >
            Sign out
          </Button>
        )
      }
    />
  );
}
