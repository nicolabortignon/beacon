import type { JoinRequest } from '@beacon/core';
import { Avatar, Button, ListGroup, ProgressCircle, Text, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo, Alert, View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { StackScroll } from '@/components/Screen';
import type { ApiError } from '@/lib/api';
import { approveJoinRequest, declineJoinRequest, listJoinRequests } from '@/lib/groupsApi';
import { failureDialog } from '@/lib/messages';
import { jobLine } from '@/lib/profile';
import { useApi } from '@/lib/session';
import { formatTimeAgo, parseTime } from '@/lib/time';
import { useNow } from '@/lib/useNow';

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly requests: readonly JoinRequest[] }
  | { readonly status: 'error'; readonly error: ApiError };

const announce = (message: string) => AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });

/** People asking to join a closed group, oldest first, for its admins and moderators. */
export default function JoinRequestsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { spacing } = useTheme();
  const now = useNow();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await listJoinRequests(api, id, signal);
      if (result.ok) setState({ status: 'loaded', requests: result.data.items });
      else if (result.error.kind !== 'aborted') setState({ status: 'error', error: result.error });
    },
    [api, id],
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

  const answer = async (request: JoinRequest, approve: boolean) => {
    const name = request.user.displayName;
    setBusy((current) => new Set(current).add(request.id));
    const result = approve ? await approveJoinRequest(api, id, request.id) : await declineJoinRequest(api, id, request.id);
    setBusy((current) => {
      const next = new Set(current);
      next.delete(request.id);
      return next;
    });
    // Already answered (by someone else, or cancelled) counts as done.
    if (result.ok || (result.error.kind === 'http' && result.error.status === 404)) {
      setState((current) => (current.status === 'loaded' ? { ...current, requests: current.requests.filter((other) => other.id !== request.id) } : current));
      announce(approve ? `${name} is now a member.` : `Declined ${name}’s request.`);
      return;
    }
    const dialog = failureDialog(approve ? `Couldn’t approve ${name}’s request` : `Couldn’t decline ${name}’s request`, result.error);
    if (dialog !== null) Alert.alert(dialog.title, dialog.message, undefined, { cancelable: true });
  };

  return (
    <StackScroll refreshing={refreshing} onRefresh={refresh}>
      <Text tone="subdued">These people have asked to join. Approving a request makes them a member.</Text>
      {state.status === 'loading' ? (
        <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
          <ProgressCircle label="Loading join requests" />
        </View>
      ) : state.status === 'error' ? (
        <ErrorNotice error={state.error} onRetry={refresh} />
      ) : state.requests.length === 0 ? (
        <View style={{ minHeight: 280 }}>
          <EmptyState icon="check" title="No requests waiting" description="When someone asks to join, their request appears here." />
        </View>
      ) : (
        <ListGroup>
          {state.requests.map((request) => (
            <RequestRow key={request.id} request={request} now={now} busy={busy.has(request.id)} onAnswer={(approve) => answer(request, approve)} />
          ))}
        </ListGroup>
      )}
    </StackScroll>
  );
}

function RequestRow({ request, now, busy, onAnswer }: { request: JoinRequest; now: number; busy: boolean; onAnswer: (approve: boolean) => void }) {
  const { spacing } = useTheme();
  const name = request.user.displayName;
  const job = jobLine(request.user);
  const asked = parseTime(request.createdAt);
  const when = asked === null ? null : `Asked ${formatTimeAgo(asked, now)}`;
  return (
    <View style={{ padding: spacing[300], gap: spacing[300] }}>
      <View accessible accessibilityLabel={[name, job, when].filter((part) => part !== null).join(', ')} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[300] }}>
        <Avatar name={name} id={request.user.id} size={44} />
        <View style={{ flex: 1, gap: spacing[50] }}>
          <Text variant="titleSm">{name}</Text>
          {job !== null ? <Text tone="subdued">{job}</Text> : null}
          {when !== null ? <Text variant="meta">{when}</Text> : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: spacing[200] }}>
        <Button variant="secondary" fillStyle="outline" disabled={busy} onPress={() => onAnswer(false)} accessibilityLabel={`Decline ${name}’s request`} style={{ flex: 1 }}>
          Decline
        </Button>
        <Button variant="primary" isPending={busy} onPress={() => onAnswer(true)} accessibilityLabel={`Approve ${name}’s request`} style={{ flex: 1 }}>
          Approve
        </Button>
      </View>
    </View>
  );
}
