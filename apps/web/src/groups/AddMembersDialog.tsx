import {GROUP_LIMITS, type Group, type UserSummary} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogContainer,
  Heading,
  InlineAlert,
  SearchField,
  Tag,
  TagGroup,
  Text
} from '@react-spectrum/s2';
import UserAddIcon from '@react-spectrum/s2/icons/UserAdd';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {keepPreviousData, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';
import {
  Autocomplete,
  ListBox,
  ListBoxItem,
  type ListBoxItemRenderProps
} from 'react-aria-components';
import {accountsApi} from '../lib/accounts';
import {errorMessage} from '../lib/errors';
import {plural} from '../lib/format';
import {groupKeys, groupsApi} from '../lib/groups';
import {roleLine} from '../lib/people';
import {toast} from '../lib/toast';
import {metadata} from '../posts/RelativeTime';

/** Typing pauses this long before people are searched. */
const PEOPLE_SEARCH_DELAY_MS = 250;

const results = style({
  display: 'flex',
  flexDirection: 'column',
  maxHeight: 240,
  overflow: 'auto',
  padding: 4,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  borderRadius: 'default',
  outlineStyle: 'none'
});

// As S2's menu items: a focus ring and a darker background for keyboard focus, and system colours
// in forced-colours mode.
const result = style<ListBoxItemRenderProps>({
  ...focusRing(),
  outlineOffset: -2,
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  paddingX: 12,
  paddingY: 8,
  borderRadius: 'sm',
  font: 'ui',
  color: {default: 'neutral', forcedColors: {default: 'ButtonText', isFocused: 'HighlightText'}},
  cursor: 'default',
  backgroundColor: {
    default: 'transparent',
    isHovered: 'gray-100',
    isFocused: {default: 'gray-100', isFocusVisible: 'gray-200', forcedColors: 'Highlight'}
  }
});

const hint = style({font: 'ui', color: 'gray-700', paddingX: 12, paddingY: 8});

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
// state lives here, in the component that renders it.
function AddMembersDialog({group, close}: {group: Group; close: () => void}) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<UserSummary[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), PEOPLE_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [input]);

  const people = useQuery({
    queryKey: ['users', 'directory', 'pick', q],
    queryFn: ({signal}) => accountsApi.directory({q, limit: 10}, signal),
    enabled: q !== '',
    placeholderData: keepPreviousData
  });
  const isFull = chosen.length >= GROUP_LIMITS.maxMembersPerAdd;
  const isChosen = (person: UserSummary) => chosen.some(choice => choice.id === person.id);
  const suggestions = q === '' ? [] : (people.data?.items ?? []).filter(p => !isChosen(p));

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
          {/* A search field over a list of matches: the arrow keys move through the list while
              typing continues, and Enter adds the highlighted person. */}
          <Autocomplete inputValue={input} onInputChange={setInput}>
            <SearchField
              label="Find people"
              description={
                isFull
                  ? `You can add up to ${GROUP_LIMITS.maxMembersPerAdd} people at a time.`
                  : 'Search by name, email address, job title or department.'
              }
              isDisabled={isFull}
              autoFocus
            />
            <ListBox
              aria-label="Matching people"
              items={suggestions}
              className={results}
              onAction={key => {
                const person = suggestions.find(candidate => candidate.id === key);
                if (person && !isFull) setChosen(previous => [...previous, person]);
              }}
              renderEmptyState={() => (
                <span className={hint}>
                  {q === ''
                    ? 'Matches appear here as you type.'
                    : people.isFetching
                      ? 'Searching…'
                      : `No one else matches “${q}”.`}
                </span>
              )}>
              {person => (
                <ListBoxItem
                  id={person.id}
                  textValue={person.displayName}
                  className={renderProps => result(renderProps)}>
                  <span>{person.displayName}</span>
                  {roleLine(person) && <span className={metadata}>{roleLine(person)}</span>}
                </ListBoxItem>
              )}
            </ListBox>
          </Autocomplete>
          <TagGroup
            label={`People to add (${chosen.length})`}
            items={chosen}
            onRemove={keys =>
              setChosen(previous => previous.filter(person => !keys.has(person.id)))
            }
            renderEmptyState={() => 'No one chosen yet.'}>
            {person => <Tag id={person.id}>{person.displayName}</Tag>}
          </TagGroup>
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
