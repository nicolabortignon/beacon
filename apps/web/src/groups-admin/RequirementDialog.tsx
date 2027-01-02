import {
  type AdminGroup,
  MAX_REQUIRED_PEOPLE,
  type RequiredScope,
  type SetGroupRequirementRequest,
  type UserSummary
} from '@beacon/core';
import {
  AlertDialog,
  Button,
  ButtonGroup,
  Content,
  Dialog,
  Heading,
  InlineAlert,
  Radio,
  RadioGroup
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {keepPreviousData, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';
import {errorMessage} from '../lib/errors';
import {plural} from '../lib/format';
import {groupKeys} from '../lib/groups';
import {
  ADMIN_GROUPS_KEY,
  groupLabel,
  groupsAdminApi,
  refusal,
  requirementPreviewQuery,
  requirementQuery
} from '../lib/groupsAdmin';
import {directorySearch} from '../lib/people';
import {toast, tryAgain} from '../lib/toast';
import {PeoplePicker} from '../ui/PeoplePicker';

/** The choice settles this long before the preview is asked for. */
const PREVIEW_DELAY_MS = 300;

const body = style({font: 'body', color: 'body', margin: 0});
const stack = style({display: 'flex', flexDirection: 'column', gap: 16});

const COMPANY_GROUP = 'Everyone is in the company group already.';
const ARCHIVED = 'This group is archived. Unarchive it first.';

/**
 * Refreshes the console's list and the group pages, which a requirement shows on (who can leave,
 * who can be removed), then runs `onSettled`.
 */
function useRefresh(onSettled: () => void) {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({queryKey: ADMIN_GROUPS_KEY}),
      queryClient.invalidateQueries({queryKey: groupKeys.all})
    ]);
    onSettled();
  };
}

/**
 * Making a group required, or changing who it's required for (Gacrux): everyone, or the people
 * chosen with the shared people picker, with how many people that adds before it's saved.
 * `onSettled` runs once it's saved or has failed and the list has been asked to refresh.
 */
export function RequirementDialog({
  group,
  onDone,
  onSettled
}: {
  group: AdminGroup;
  onDone: () => void;
  onSettled: () => void;
}) {
  const name = groupLabel(group);
  const refresh = useRefresh(onSettled);
  const isEditing = group.isRequired;
  // Editing starts from the list as it is; a new requirement starts from everyone.
  const current = useQuery({...requirementQuery(group.id), enabled: isEditing});
  const [scope, setScope] = useState<RequiredScope>(group.requirement?.scope ?? 'everyone');
  const [people, setPeople] = useState<UserSummary[]>([]);
  const [isLoaded, setLoaded] = useState(!isEditing);
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  const [isMissing, setMissing] = useState(false);
  useEffect(() => {
    if (isLoaded || !current.data) return;
    setScope(current.data.scope ?? 'everyone');
    setPeople(current.data.people);
    setLoaded(true);
  }, [current.data, isLoaded]);

  const request: SetGroupRequirementRequest | null =
    scope === 'everyone'
      ? {scope}
      : people.length > 0
        ? {scope, userIds: people.map(person => person.id)}
        : null;
  // Previews wait for the choice to settle, so choosing five people asks once, not five times.
  const requestKey = JSON.stringify(request);
  const [settled, setSettled] = useState(request);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(JSON.parse(requestKey)), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [requestKey]);
  const preview = useQuery({
    ...requirementPreviewQuery(group.id, settled ?? {scope: 'everyone'}),
    enabled: isLoaded && settled !== null,
    placeholderData: keepPreviousData
  });
  const previewText =
    request === null
      ? 'Choose the people it’s required for.'
      : preview.isError
        ? `How many people it adds couldn’t be worked out. ${errorMessage(preview.error)}`
        : !preview.data || preview.isPlaceholderData || settled === null
          ? 'Counting who it adds…'
          : preview.data.toAdd === 0
            ? `Everyone it covers is in ${name} already.`
            : `${plural(preview.data.toAdd, 'person', 'people')} will be added to ${name}.`;

  const save = useMutation({
    mutationFn: (wanted: SetGroupRequirementRequest) =>
      groupsAdminApi.setRequirement(group.id, wanted),
    onSuccess: ({added}, wanted) => {
      const who =
        wanted.scope === 'everyone'
          ? 'everyone'
          : plural(wanted.userIds?.length ?? 0, 'person', 'people');
      toast(
        'positive',
        added > 0
          ? `${name} is now required for ${who}. ${plural(added, 'person was', 'people were')} added.`
          : `${name} is now required for ${who}`
      );
      onDone();
    },
    onError: error =>
      setFailure(previous => ({
        id: (previous?.id ?? 0) + 1,
        message: refusal(error, {
          company_group: COMPANY_GROUP,
          group_archived: ARCHIVED,
          validation_failed:
            'Some of these people can’t be required: they may have been deactivated. Check the list and try again.'
        })
      })),
    onSettled: refresh
  });

  const isFull = people.length >= MAX_REQUIRED_PEOPLE;
  return (
    <Dialog size="M">
      <Heading slot="title">
        {isEditing ? `Change who ${name} is required for` : `Make ${name} required`}
      </Heading>
      <Content>
        <div className={stack}>
          {failure && (
            <InlineAlert key={failure.id} variant="negative" autoFocus>
              <Content>{failure.message}</Content>
            </InlineAlert>
          )}
          {isEditing && current.isError ? (
            <InlineAlert variant="negative">
              <Heading>Who it’s required for couldn’t be loaded</Heading>
              <Content>{errorMessage(current.error)}</Content>
            </InlineAlert>
          ) : (
            <>
              <RadioGroup
                label="Required for"
                value={scope}
                isDisabled={!isLoaded}
                onChange={value => setScope(value as RequiredScope)}>
                <Radio value="everyone">
                  Everyone: everyone in your organisation, and everyone who joins later
                </Radio>
                <Radio value="people">Chosen people: only the people you choose</Radio>
              </RadioGroup>
              {scope === 'people' && isLoaded && (
                <PeoplePicker
                  label="Find people"
                  selectedLabel="Required people"
                  selected={people}
                  onSelectedChange={chosen => {
                    setPeople(chosen);
                    setMissing(false);
                  }}
                  search={directorySearch}
                  maxSelected={MAX_REQUIRED_PEOPLE}
                  description={
                    isFull
                      ? `A group can be required for up to ${MAX_REQUIRED_PEOPLE} people. For more, require it for everyone.`
                      : undefined
                  }
                  errorMessage={isMissing ? 'Choose at least one person.' : undefined}
                />
              )}
              <p className={body} role="status" aria-live="polite">
                {previewText}
              </p>
              <p className={body}>
                {`People it’s required for can’t leave ${name}. If you stop requiring it, they stay in it and can leave.`}
                {isEditing && group.requirement?.scope === 'people'
                  ? ` People you take off the list stay in ${name} and can leave if they want.`
                  : ''}
                {isEditing && group.requirement?.scope === 'everyone' && scope === 'people'
                  ? ' People you don’t choose stay in it and can leave if they want.'
                  : ''}
              </p>
            </>
          )}
        </div>
      </Content>
      <ButtonGroup>
        <Button variant="secondary" onPress={onDone}>
          Cancel
        </Button>
        <Button
          variant="accent"
          isDisabled={!isLoaded}
          isPending={save.isPending}
          onPress={() => {
            setFailure(null);
            if (request === null) setMissing(true);
            else save.mutate(request);
          }}>
          {isEditing ? 'Save' : 'Make required'}
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}

/** Stopping a group's requirement, after saying what it leaves as it is. */
export function StopRequiring({group, onSettled}: {group: AdminGroup; onSettled: () => void}) {
  const name = groupLabel(group);
  const refresh = useRefresh(onSettled);
  const stop = useMutation({
    mutationFn: () => groupsAdminApi.stopRequiring(group.id),
    onSuccess: () =>
      toast(
        'positive',
        group.isHidden ? 'The secret group is no longer required' : `${name} is no longer required`
      ),
    onError: error =>
      toast(
        'negative',
        `${group.isHidden ? 'The secret group' : name} is still required. ${refusal(error)}`,
        tryAgain(error, () => stop.mutate())
      ),
    onSettled: refresh
  });
  return (
    <AlertDialog
      title={group.isHidden ? 'Stop requiring this secret group?' : `Stop requiring ${name}?`}
      variant="confirmation"
      primaryActionLabel="Stop requiring"
      cancelLabel="Cancel"
      onPrimaryAction={() => stop.mutate()}>
      {group.isHidden
        ? 'You’re not in it. Its members stay in it, and anyone can leave if they want.'
        : 'Its members stay in it, and anyone can leave if they want.'}
    </AlertDialog>
  );
}
