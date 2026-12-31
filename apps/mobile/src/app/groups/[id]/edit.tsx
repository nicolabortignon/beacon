import type { Group } from '@beacon/core';
import { ProgressCircle, useTheme } from '@beacon/ui-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { ErrorNotice } from '@/components/ErrorNotice';
import { GroupForm } from '@/components/GroupForm';
import { StackScroll } from '@/components/Screen';
import type { ApiError } from '@/lib/api';
import { appEvents } from '@/lib/events';
import { groupChanges, groupDraft } from '@/lib/groupForm';
import { getGroup, updateGroup } from '@/lib/groupsApi';
import { useApi } from '@/lib/session';

type LoadState = { readonly status: 'loading' } | { readonly status: 'loaded'; readonly group: Group } | { readonly status: 'error'; readonly error: ApiError };

/** Edit a group's name, description, privacy and posting mode (`PATCH /groups/{id}`), for its admins. */
export default function EditGroupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const router = useRouter();
  const { spacing } = useTheme();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [saved, setSaved] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const result = await getGroup(api, id, signal);
      if (result.ok) setState({ status: 'loaded', group: result.data });
      else if (result.error.kind !== 'aborted') setState({ status: 'error', error: result.error });
    },
    [api, id],
  );

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // Go back once saved, after the render that lifts the unsaved-changes guard.
  useEffect(() => {
    if (saved) router.back();
  }, [saved, router]);

  if (state.status !== 'loaded') {
    return (
      <StackScroll>
        {state.status === 'loading' ? (
          <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
            <ProgressCircle label="Loading the group" />
          </View>
        ) : (
          <ErrorNotice error={state.error} onRetry={() => load()} />
        )}
      </StackScroll>
    );
  }

  const { group } = state;
  return (
    <GroupForm
      key={group.id}
      initial={groupDraft(group)}
      group={group}
      submitLabel="Save changes"
      saved={saved}
      onSubmit={async (draft) => {
        const changes = groupChanges(group, draft);
        if (Object.keys(changes).length > 0) {
          const result = await updateGroup(api, group.id, changes);
          if (!result.ok) return result.error;
          appEvents.emit({ type: 'group-changed', group: result.data });
          AccessibilityInfo.announceForAccessibilityWithOptions('Group saved.', { queue: true });
        }
        setSaved(true);
        return null;
      }}
    />
  );
}
