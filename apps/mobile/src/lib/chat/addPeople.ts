// Adding people to a group chat (Bellatrix, "Sharing a group chat's history"), without React: the
// "Chat history" question and its options, how many people there's room for, choosing them, what the
// screen, its matches and its Add button say, and why it was refused. The web app's Add people dialog uses the
// same words; the toast comes from @beacon/core (`peopleAdded`, `addedPeopleMessage`), which both
// apps share. Pure, so it can be unit-tested in Node.

import { CHAT_LIMITS, type UserSummary } from '@beacon/core';
import type { RadioGroupOption } from '@beacon/ui-native';
import type { ApiError } from '../api';
import { canLoadMore, type DirectoryState } from '../directory';
import { apiErrorMessage, type ErrorMessage } from '../messages';

/** The answer to "Chat history": only new messages (the default), or the chat's history shared. */
export type HistoryChoice = 'new' | 'shared';

export const HISTORY_LABEL = 'Chat history';

/** The help under the options: the choice isn't secret. */
export const HISTORY_HELP = 'Everyone in this conversation can see which you chose.';

/** Two answers, both named, "Only new messages" first: it's chosen to start with. */
export const HISTORY_OPTIONS: readonly RadioGroupOption<HistoryChoice>[] = [
  { value: 'new', label: 'Only new messages', description: 'They can read messages sent from now on.' },
  { value: 'shared', label: 'Share the chat’s history', description: 'They can also read earlier messages, as far back as you can.' },
];

/**
 * `shareHistory` for the request: as chosen when there was a choice (the admin could see a message),
 * and left out when there wasn't, which shares nothing.
 */
export function sharedHistory(canShare: boolean, choice: HistoryChoice): boolean | undefined {
  return canShare ? choice === 'shared' : undefined;
}

/** How many more people a group with `memberCount` people can take. */
export function roomToAdd(memberCount: number): number {
  return Math.max(0, CHAT_LIMITS.maxMembers - memberCount);
}

/** The people chosen, with `person` added, or taken away if chosen already; none past `room`. */
export function toggleToAdd(chosen: ReadonlyMap<string, UserSummary>, person: UserSummary, room: number): ReadonlyMap<string, UserSummary> {
  const next = new Map(chosen);
  if (next.has(person.id)) next.delete(person.id);
  else if (next.size < room) next.set(person.id, person);
  else return chosen;
  return next;
}

/** The line under the search field, read out as it changes. */
export function chosenText(count: number, room: number): string {
  if (count === 0) return 'Choose the people to add.';
  if (count >= room) return `${count} chosen. A group chat can have up to ${CHAT_LIMITS.maxMembers} people.`;
  return `${count} chosen`;
}

/**
 * Whether the screen asks for the directory's next page by itself: it lists 25 people a page and the
 * screen leaves out people already in the chat, so a page can offer nobody, and an empty list can't
 * be scrolled to ask for more. `shown` is how many of those listed it offers.
 */
export function needsNextPage(directory: DirectoryState, shown: number): boolean {
  return shown === 0 && canLoadMore(directory);
}

/** What the matches show when they offer nobody (`noOneShown`). */
export type NoOneShown =
  | { readonly kind: 'searching' }
  | { readonly kind: 'failed'; readonly error: ApiError }
  | { readonly kind: 'text'; readonly text: string };

/**
 * What the matches show when they offer nobody: progress while a search or a next page is on its way
 * or about to be asked for (`needsNextPage`), so it never says no one matches while more pages may;
 * the failure (of the search, or of a next page when everyone listed so far is in the chat); or why
 * nobody is offered, once every page has answered: everyone who matches is in `title` already, or
 * the directory found no one.
 */
export function noOneShown(directory: DirectoryState, title: string): NoOneShown {
  if (directory.status === 'loading') return { kind: 'searching' };
  if (directory.status === 'error' && directory.error !== null) return { kind: 'failed', error: directory.error };
  if (canLoadMore(directory)) return { kind: 'searching' };
  // Add people searches by name only: the directory's department and location filters stay unset.
  const query = directory.query.q;
  if (directory.items.length > 0) {
    return { kind: 'text', text: query !== '' ? `Everyone matching ‘${query}’ is already in ${title}.` : `Everyone is already in ${title}.` };
  }
  return { kind: 'text', text: query !== '' ? `No one matches ‘${query}’.` : 'No one to add yet.' };
}

/** The header's Add button to screen readers: the count is heard, though only "Add" fits on screen. */
export function addLabel(count: number): string {
  if (count === 0) return 'Add';
  return count === 1 ? 'Add 1 person' : `Add ${count} people`;
}

/** Why nobody was added, for the alert at the top: the server's reason about the people when it gave one. */
export function addRefusal(error: ApiError): ErrorMessage {
  const title = 'No one was added';
  if (error.kind === 'http' && error.code === 'validation_failed') {
    const reason = error.fieldErrors.find((problem) => problem.field === 'userIds')?.message;
    return { title, detail: reason ?? 'Some of these people can’t be added. Check the list and try again.' };
  }
  if (error.kind === 'http' && error.code === 'forbidden') return { title, detail: 'Only this group chat’s admins can add people to it.' };
  return apiErrorMessage(error);
}
