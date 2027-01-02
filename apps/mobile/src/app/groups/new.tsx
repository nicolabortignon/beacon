import type { Group } from '@beacon/core';
import { useShowToast } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { GroupForm } from '@/components/GroupForm';
import { appEvents } from '@/lib/events';
import { NEW_GROUP_DRAFT, createGroupRequest } from '@/lib/groupForm';
import { createGroup } from '@/lib/groupsApi';
import { useApi } from '@/lib/session';

/** Create a group (`POST /groups`); the creator becomes its admin. Pushed from the Groups tab. */
export default function NewGroupScreen() {
  const api = useApi();
  const router = useRouter();
  const showToast = useShowToast();
  const [created, setCreated] = useState<Group | null>(null);

  // Open the new group once saved, after the render that lifts the unsaved-changes guard.
  useEffect(() => {
    if (created !== null) router.replace({ pathname: '/groups/[id]', params: { id: created.id } });
  }, [created, router]);

  return (
    <GroupForm
      initial={NEW_GROUP_DRAFT}
      submitLabel="Create group"
      saved={created !== null}
      onSubmit={async (draft) => {
        const result = await createGroup(api, createGroupRequest(draft));
        if (!result.ok) return result.error;
        appEvents.emit({ type: 'group-changed', group: result.data });
        showToast('positive', `${result.data.name} created.`);
        setCreated(result.data);
        return null;
      }}
    />
  );
}
