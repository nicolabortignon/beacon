import { moreManagersLabel, reportingLineRows, type UserProfile } from '@beacon/core';
import { Button, InlineAlert, ListGroup, ListItem, ProgressCircle, Text, useTheme } from '@beacon/ui-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { PersonRow } from '@/components/PersonRow';
import { ProfileFacts, ProfileHeader } from '@/components/Profile';
import { StackScroll } from '@/components/Screen';
import { getUser } from '@/lib/accountsApi';
import type { ApiError } from '@/lib/api';
import { startDirectConversation } from '@/lib/chat/chatApi';
import { apiErrorMessage } from '@/lib/messages';
import { getOrgChartChain } from '@/lib/orgChartApi';
import { chainFailure, managersToShow, revealedAnnouncement, shouldLoadChain, type ChainState } from '@/lib/reportingLine';
import { useApi, useSession } from '@/lib/session';
import { useShowFailure } from '@/lib/toast';

type ProfileState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly profile: UserProfile }
  | { readonly status: 'error'; readonly error: ApiError };

/** A colleague's profile (GET /users/{id}), with everyone they report to and their direct reports. */
export default function PersonScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const { user: me } = useSession();
  const router = useRouter();
  const { spacing } = useTheme();
  const showFailure = useShowFailure();
  const [state, setState] = useState<ProfileState>({ status: 'loading' });
  const [chain, setChain] = useState<ChainState>({ status: 'idle' });
  const [lineExpanded, setLineExpanded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [openingChat, setOpeningChat] = useState(false);

  /** The rest of the reporting line, above the direct manager the profile carries. */
  const loadChain = useCallback(
    async (profile: UserProfile, signal?: AbortSignal) => {
      if (!shouldLoadChain(profile)) {
        setChain({ status: 'idle' });
        return;
      }
      // A chain already shown stays while it's refreshed.
      setChain((current) => (current.status === 'loaded' ? current : { status: 'loading' }));
      const result = await getOrgChartChain(api, profile.id, signal);
      if (result.ok) setChain({ status: 'loaded', people: result.data.people });
      else if (result.error.kind !== 'aborted') setChain({ status: 'failed', error: result.error });
    },
    [api],
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await getUser(api, id, signal);
      if (result.ok) {
        setState({ status: 'loaded', profile: result.data });
        await loadChain(result.data, signal);
      } else if (result.error.kind !== 'aborted') setState({ status: 'error', error: result.error });
    },
    [api, id, loadChain],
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

  /** Their one-to-one with you: new, or as it is. */
  const message = async (person: { id: string; displayName: string }) => {
    if (openingChat) return;
    setOpeningChat(true);
    const result = await startDirectConversation(api, person.id);
    setOpeningChat(false);
    if (!result.ok) {
      showFailure(`A chat with ${person.displayName} couldn’t be started`, result.error, () => message(person));
      return;
    }
    router.push({ pathname: '/chat/[id]', params: { id: result.data.id } });
  };

  if (state.status === 'loading') {
    return (
      <StackScroll>
        <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
          <ProgressCircle label="Loading profile" />
        </View>
      </StackScroll>
    );
  }

  if (state.status === 'error') {
    const missing = state.error.kind === 'http' && state.error.status === 404;
    const message = apiErrorMessage(state.error);
    return (
      <StackScroll refreshing={refreshing} onRefresh={refresh}>
        {missing ? (
          <View style={{ gap: spacing[100], paddingVertical: spacing[600] }}>
            <Text variant="headingXs" style={{ textAlign: 'center' }}>
              This person isn't in the directory
            </Text>
            <Text tone="subdued" style={{ textAlign: 'center' }}>
              They may have left the organisation, or the link may be out of date.
            </Text>
          </View>
        ) : (
          <InlineAlert
            variant="notice"
            title={message.title}
            action={
              <Button variant="secondary" onPress={refresh}>
                Try again
              </Button>
            }
          >
            {message.detail}
          </InlineAlert>
        )}
      </StackScroll>
    );
  }

  const { profile } = state;
  const managers = managersToShow(profile, chain);
  const lineError = chainFailure(chain);
  const isMe = me !== null && me.id === profile.id;
  // Your own profile follows your edits straight away.
  const shown = isMe ? { ...profile, ...me } : profile;
  return (
    <StackScroll refreshing={refreshing} onRefresh={refresh}>
      <Stack.Screen options={{ title: shown.displayName }} />
      <ProfileHeader user={shown} />
      {isMe ? (
        <Button variant="secondary" fillStyle="outline" onPress={() => router.push('/settings/profile')}>
          Edit profile
        </Button>
      ) : null}
      {!isMe && profile.status === 'active' ? (
        <Button variant="accent" isPending={openingChat} accessibilityHint="Opens your chat with them" onPress={() => void message(profile)}>
          Message
        </Button>
      ) : null}
      {profile.status === 'active' ? (
        <Button
          variant="secondary"
          fillStyle="outline"
          accessibilityHint="Shows where they sit in the organisation, with their managers and direct reports"
          onPress={() => router.push({ pathname: '/people/org-chart/[id]', params: { id: profile.id } })}
        >
          Show in org chart
        </Button>
      ) : null}
      <ProfileFacts user={shown} linkEmail={!isMe} linkDirectory />
      {managers.length > 0 ? (
        <View style={{ gap: spacing[200] }}>
          <ListGroup title="Reports to">
            {reportingLineRows(managers, lineExpanded).map((row) =>
              row.kind === 'person' ? (
                <PersonRow key={row.person.id} person={row.person} />
              ) : (
                <ListItem
                  key="more"
                  title={moreManagersLabel(row.count)}
                  accessibilityHint="Shows every manager in between"
                  onPress={() => {
                    setLineExpanded(true);
                    AccessibilityInfo.announceForAccessibilityWithOptions(revealedAnnouncement(managers.length), { queue: true });
                  }}
                />
              ),
            )}
          </ListGroup>
          {lineError !== null ? (
            <InlineAlert
              variant="notice"
              title="The rest of the reporting line couldn't be loaded"
              action={
                <Button variant="secondary" onPress={() => loadChain(profile)}>
                  Try again
                </Button>
              }
            >
              {apiErrorMessage(lineError).detail}
            </InlineAlert>
          ) : null}
        </View>
      ) : null}
      {profile.reports.length > 0 ? (
        <ListGroup title={`Direct reports (${profile.reports.length})`}>
          {profile.reports.map((report) => (
            <PersonRow key={report.id} person={report} />
          ))}
        </ListGroup>
      ) : null}
    </StackScroll>
  );
}
