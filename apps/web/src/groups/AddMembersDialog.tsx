import {GROUP_LIMITS, type Group, type UserSummary} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogContainer,
  Heading,
  InlineAlert,
  Text
} from '@react-spectrum/s2';
import UserAddIcon from '@react-spectrum/s2/icons/UserAdd';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import {errorMessage} from '../lib/errors';
import {plural} from '../lib/format';
import {groupKeys, groupsApi} from '../lib/groups';
import {directorySearch} from '../lib/people';
import {toast} from '../lib/toast';
import {PeoplePicker} from '../ui/PeoplePicker';

/** The "Add people" button and its dialog, for group admins and moderators. */
export function AddMembersButton({group}: {group: Group}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onPress={() => setOpen(true)}>
        <UserAddIcon />
        <Text>Add people</Text>
      </Button>
      <DialogContainer onDismiss={() => setOpen(false)}>
        {isOpen && <AddMembersDialog group={group} close={() => setOpen(false)} />}
      </DialogContainer>
    </>
  );
}

// S2's Dialog renders its children several times, once per part of its layout, so the dialog's
// state lives here, in the component that renders it. (`Content`'s children are rendered once,
// so the people picker keeps what's typed.) Picking people is Beacon's shared `PeoplePicker`, as
// in New chat.
function AddMembersDialog({group, close}: {group: Group; close: () => void}) {
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState<UserSummary[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const isFull = chosen.length >= GROUP_LIMITS.maxMembersPerAdd;

  const add = useMutation({
    mutationFn: () => groupsApi.addMembers(group.id, {userIds: chosen.map(person => person.id)}),
    onSuccess: ({added}) => {
      void queryClient.invalidateQueries({queryKey: groupKeys.members(group.id)});
      void queryClient.invalidateQueries({queryKey: groupKeys.detail(group.id)});
      close();
      const skipped = chosen.length - added;
      toast(
        'positive',
        added === 0
          ? 'Everyone you chose was already in the group.'
          : `Added ${plural(added, 'person', 'people')} to ${group.name}.` +
              (skipped > 0 ? ` ${plural(skipped, 'was', 'were')} already in it.` : '')
      );
    },
    onError: error =>
      setFailure(
        errorMessage(error, {
          group_archived: 'This group is archived, so nobody can be added.',
          validation_failed: 'Some of these people can’t be added. Check the list and try again.'
        })
      )
  });

  return (
    <Dialog size="M">
      <Heading slot="title">{`Add people to ${group.name}`}</Heading>
      <Content>
        <div className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
          {failure && (
            <InlineAlert variant="negative" autoFocus>
              <Content>{failure}</Content>
            </InlineAlert>
          )}
          <PeoplePicker
            label="Find people"
            selectedLabel="People to add"
            selected={chosen}
            onSelectedChange={setChosen}
            search={directorySearch}
            maxSelected={GROUP_LIMITS.maxMembersPerAdd}
            description={
              isFull
                ? `You can add up to ${GROUP_LIMITS.maxMembersPerAdd} people at a time.`
                : undefined
            }
            autoFocus
          />
        </div>
      </Content>
      <ButtonGroup>
        <Button variant="secondary" onPress={close}>
          Cancel
        </Button>
        <Button
          variant="accent"
          isDisabled={chosen.length === 0}
          isPending={add.isPending}
          onPress={() => {
            setFailure(null);
            add.mutate();
          }}>
          {chosen.length > 1 ? `Add ${chosen.length} people` : 'Add'}
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}
