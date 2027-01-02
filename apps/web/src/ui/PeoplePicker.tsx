// Choosing several people by searching for them, for New chat and a group's Add people.
//
// - S2 gap (S2 1.9.0): S2 has no people picker. `ComboBox` picks one value and always allows an
//   empty collection, so clearing it after each pick reopens an empty "No results" list, which
//   hides the rest of the dialog from screen readers; `Picker` can't search; `ListBox` isn't
//   exported, so a search field over a listbox (React Aria's `Autocomplete`) would need a
//   hand-styled list.
// - Composes (all S2): a `SearchField`, a `ListView` of the people matching what's typed (name,
//   and job title and department), and a `TagGroup` of the people chosen, removable. Beacon's
//   shared announcer (`ui/announce.ts`) speaks what the eye sees change elsewhere.
// - Tokens: a 16 gap between the three; S2's own inside each. Role lines are the rows'
//   `description` slot, which `styles/global.css` sets in Geist Mono 12/16.
// - Behaviour: Tab moves field → matches (arrow keys move, Enter or a click chooses) → chosen
//   tags (arrow keys move, Delete or Backspace removes), and Shift+Tab goes back. Enter in the
//   field chooses the first match. Choosing someone empties the field, and the people chosen (and
//   anyone in `exclude`) are left out of the matches. At `maxSelected` the field is disabled.
//   `isDisabled` disables it all (the field, the matches and the chosen tags), as while the people
//   chosen are being sent.
//   While a search runs the list shows S2's loading spinner (`loadingState`); with no matches it
//   says so. Screen readers hear how many people a search found (or that no one matches), and
//   who was added or removed.
// - Exit: an S2 people picker (a multi-select `ComboBox` with tags), or S2 exporting `ListBox`
//   for use inside `Autocomplete`.

import type {UserSummary} from '@beacon/core';
import {ListView, ListViewItem, SearchField, Tag, TagGroup, Text} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {keepPreviousData, type QueryKey, useQuery} from '@tanstack/react-query';
import {useEffect, useState} from 'react';
import type {Key} from 'react-aria-components';
import {errorMessage} from '../lib/errors';
import {plural} from '../lib/format';
import {roleLine} from '../lib/people';
import {announce} from './announce';

/** Typing pauses this long before people are searched. */
const PEOPLE_SEARCH_DELAY_MS = 250;

/**
 * How a picker finds people for the text typed: TanStack Query's key and function. The key must
 * include the text. `lib/people.ts`'s `directorySearch` searches the whole directory.
 */
export interface PeopleSearch {
  queryKey: QueryKey;
  queryFn: (context: {signal: AbortSignal}) => Promise<readonly UserSummary[]>;
}

export interface PeoplePickerProps {
  /** The search field's label: "Find people". */
  label: string;
  /** The chosen people's label, before their count: "People to add" reads "People to add (2)". */
  selectedLabel: string;
  /** The people chosen so far, in the order they were chosen. */
  selected: readonly UserSummary[];
  /** Called with the new list when someone is chosen or removed. */
  onSelectedChange: (selected: UserSummary[]) => void;
  /** The search for the text typed (trimmed, never empty), so each caller keeps its endpoint. */
  search: (query: string) => PeopleSearch;
  /** IDs never offered, such as the reader's own. */
  exclude?: readonly string[];
  /** The most people that can be chosen. Reaching it disables the search field. */
  maxSelected?: number;
  /** The search field's help text. Defaults to what can be searched for. */
  description?: string;
  /** Why the people chosen can't be used, shown under them. */
  errorMessage?: string;
  /** Focuses the search field on mount, as a dialog that opens for picking should. */
  autoFocus?: boolean;
  /** Nothing can be typed, chosen or removed: while the people chosen are being sent, say. */
  isDisabled?: boolean;
}

const stack = style({display: 'flex', flexDirection: 'column', gap: 16});

/**
 * A search field, the people matching it, and the people chosen. It keeps what's typed itself;
 * the caller keeps who's chosen. Inside an S2 `Dialog`, put it in the `Content`, which S2 renders
 * once.
 */
export function PeoplePicker({
  label,
  selectedLabel,
  selected,
  onSelectedChange,
  search,
  exclude = [],
  maxSelected = Infinity,
  description = 'Search by name, email address, job title or department.',
  errorMessage: selectedError,
  autoFocus,
  isDisabled = false
}: PeoplePickerProps) {
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), PEOPLE_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [input]);

  const people = useQuery({
    ...search(q),
    enabled: q !== '',
    placeholderData: keepPreviousData
  });
  const typed = input.trim();
  const isFull = selected.length >= maxSelected;
  const isSearching = typed !== '' && (people.isFetching || q !== typed);
  // Nothing while the field is empty: choosing someone empties it.
  const suggestions =
    q === '' || typed === ''
      ? []
      : (people.data ?? []).filter(
          person =>
            !exclude.includes(person.id) && !selected.some(choice => choice.id === person.id)
        );

  // Once a search has answered for what's typed now, say what it found. Only then: the count
  // changing as people are chosen or removed is heard through those announcements instead.
  const hasAnswered = q !== '' && q === typed && !people.isFetching && !people.isPlaceholderData;
  useEffect(() => {
    if (!hasAnswered) return;
    if (people.isError) announce(errorMessage(people.error));
    else if (suggestions.length === 0) announce(`No one else matches “${q}”.`);
    else announce(`${plural(suggestions.length, 'person', 'people')} found.`);
    // Only a new answer is announced, not every change to what it offers.
  }, [hasAnswered, q, people.dataUpdatedAt, people.errorUpdatedAt]);

  function choose(person: UserSummary | undefined) {
    if (!person || isFull || isDisabled) return;
    onSelectedChange([...selected, person]);
    setInput('');
    announce(`Added ${person.displayName}.`);
  }

  function remove(keys: Set<Key>) {
    const removed = selected.filter(person => keys.has(person.id));
    if (removed.length === 0 || isDisabled) return;
    onSelectedChange(selected.filter(person => !keys.has(person.id)));
    announce(`Removed ${removed.map(person => person.displayName).join(', ')}.`);
  }

  return (
    <div className={stack}>
      <SearchField
        label={label}
        description={description}
        value={input}
        onChange={setInput}
        onSubmit={() => choose(suggestions[0])}
        isDisabled={isFull || isDisabled}
        autoFocus={autoFocus}
      />
      <ListView
        aria-label="Matching people"
        items={suggestions}
        selectionMode="none"
        overflowMode="wrap"
        loadingState={isSearching ? 'loading' : 'idle'}
        disabledKeys={isDisabled ? suggestions.map(person => person.id) : undefined}
        onAction={key => choose(suggestions.find(person => person.id === key))}
        renderEmptyState={() =>
          typed === ''
            ? 'Matches appear here as you type.'
            : people.isError
              ? errorMessage(people.error)
              : `No one else matches “${q}”.`
        }>
        {person => (
          <ListViewItem id={person.id} textValue={person.displayName}>
            <Text slot="label">{person.displayName}</Text>
            {roleLine(person) && <Text slot="description">{roleLine(person)}</Text>}
          </ListViewItem>
        )}
      </ListView>
      <TagGroup
        label={`${selectedLabel} (${selected.length})`}
        items={selected}
        onRemove={remove}
        disabledKeys={isDisabled ? selected.map(person => person.id) : undefined}
        isInvalid={selectedError !== undefined}
        errorMessage={selectedError}
        renderEmptyState={() => 'No one chosen yet.'}>
        {person => <Tag id={person.id}>{person.displayName}</Tag>}
      </TagGroup>
    </div>
  );
}
