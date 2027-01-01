// Starting a chat, without React: choosing people (one for a one-to-one, more for a group), what the
// screen says, and the request that starts it. The web app's "New chat" dialog uses the same words.
// Pure apart from the injected API, so it can be unit-tested in Node.

import { CHAT_LIMITS, type Conversation, type UserSummary } from '@beacon/core';
import type { ApiClient, ApiError, ApiResult } from '../api';
import { createConversation, startDirectConversation } from './chatApi';

/** People a group can have besides the reader. */
export const MAX_OTHERS = CHAT_LIMITS.maxMembers - 1;

/** The people chosen, with `person` added, or taken away if chosen already; none past the limit. */
export function toggleChosen(chosen: ReadonlyMap<string, UserSummary>, person: UserSummary): ReadonlyMap<string, UserSummary> {
  const next = new Map(chosen);
  if (next.has(person.id)) next.delete(person.id);
  else if (next.size < MAX_OTHERS) next.set(person.id, person);
  else return chosen;
  return next;
}

/** The header button: a one-to-one or a group. */
export function startLabel(count: number): string {
  return count > 1 ? 'Start group chat' : 'Start chat';
}

/** The line under the search field. */
export function chosenText(count: number): string {
  if (count === 0) return 'Choose one person, or more for a group chat.';
  if (count >= MAX_OTHERS) return `A group chat can have up to ${CHAT_LIMITS.maxMembers} people, you included.`;
  return `${count} chosen`;
}

/** One person: their one-to-one, new or as it is. More: a new group, named or not. */
export function startChat(api: ApiClient, people: readonly string[], name: string): Promise<ApiResult<Conversation>> {
  const [only] = people;
  if (people.length === 1 && only !== undefined) return startDirectConversation(api, only);
  return createConversation(api, people, name);
}

/** The server's words about the group's name, when it turned the name down. */
export function nameError(error: ApiError): string | undefined {
  if (error.kind !== 'http' || error.code !== 'validation_failed') return undefined;
  return error.fieldErrors.find((problem) => problem.field === 'name')?.message;
}
