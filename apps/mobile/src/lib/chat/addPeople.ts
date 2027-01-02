// Adding people to a group chat (Bellatrix, "Sharing a group chat's history"), without React: the
// "Chat history" question and its options, how many people there's room for, choosing them, what the
// screen and its Add button say, how many the server's answer says were added, the toast, and why it
// was refused. The web app's Add people dialog uses the same words. Pure, so it can be unit-tested in
// Node.

import { CHAT_LIMITS, type ConversationMember, type UserSummary } from '@beacon/core';
import type { RadioGroupOption } from '@beacon/ui-native';
import type { ApiError } from '../api';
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

/** The header's Add button to screen readers: the count is heard, though only "Add" fits on screen. */
export function addLabel(count: number): string {
  if (count === 0) return 'Add';
  return count === 1 ? 'Add 1 person' : `Add ${count} people`;
}

/**
 * How many people the request added, from the server's answer (everyone in it now): those sent who
 * are in it, weren't before, and were added by the reader. People already in it are skipped by the
 * server, and someone another admin added meanwhile isn't this addition's. A newcomer whose adder
 * the answer doesn't name counts as added.
 */
export function addedCount(sent: readonly string[], answer: readonly ConversationMember[], before: ReadonlySet<string>, myId: string): number {
  const asked = new Set(sent);
  return answer.filter((person) => asked.has(person.user.id) && !before.has(person.user.id) && (person.addedBy?.id ?? myId) === myId).length;
}

/**
 * The toast once added: "Added 3 people to Launch crew.", with "They can read the chat's history."
 * when it was shared (as sent, not as the screen shows it afterwards).
 */
export function addedText(added: number, title: string, shared: boolean | undefined): string {
  if (added === 0) return `Everyone you chose is already in ${title}.`;
  const people = added === 1 ? '1 person' : `${added} people`;
  return shared === true ? `Added ${people} to ${title}. They can read the chat’s history.` : `Added ${people} to ${title}.`;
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
