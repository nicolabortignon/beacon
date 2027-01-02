import { CHAT_LIMITS, type ApiErrorCode, type UserSummary } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { ada, bo } from '../../test/chatFixtures';
import type { ApiError } from '../api';
import { initialDirectoryState, type DirectoryState } from '../directory';
import {
  HISTORY_HELP,
  HISTORY_LABEL,
  HISTORY_OPTIONS,
  addLabel,
  addRefusal,
  chosenText,
  needsNextPage,
  noOneShown,
  roomToAdd,
  sharedHistory,
  toggleToAdd,
} from './addPeople';

function http(status: number, code: ApiErrorCode | null, fieldErrors: { field: string; message: string }[] = []): ApiError {
  return { kind: 'http', status, code, title: null, detail: null, fieldErrors, retryAfterSeconds: null };
}

describe('the history choice', () => {
  it('asks "Chat history", only new messages first, each option with what it means', () => {
    expect(HISTORY_LABEL).toBe('Chat history');
    expect(HISTORY_HELP).toBe('Everyone in this conversation can see which you chose.');
    expect(HISTORY_OPTIONS).toEqual([
      { value: 'new', label: 'Only new messages', description: 'They can read messages sent from now on.' },
      { value: 'shared', label: 'Share the chat’s history', description: 'They can also read earlier messages, as far back as you can.' },
    ]);
  });

  it('is sent as chosen when there was a choice, and left out when there wasn’t', () => {
    expect(sharedHistory(true, 'shared')).toBe(true);
    expect(sharedHistory(true, 'new')).toBe(false);
    expect(sharedHistory(false, 'shared')).toBeUndefined();
  });
});

describe('roomToAdd', () => {
  it('is what the group has left of its 250, never below none', () => {
    expect(roomToAdd(3)).toBe(CHAT_LIMITS.maxMembers - 3);
    expect(roomToAdd(CHAT_LIMITS.maxMembers)).toBe(0);
    expect(roomToAdd(CHAT_LIMITS.maxMembers + 2)).toBe(0);
  });
});

describe('toggleToAdd', () => {
  const none: ReadonlyMap<string, UserSummary> = new Map();

  it('chooses and unchooses people', () => {
    const chosen = toggleToAdd(none, ada, 5);
    expect([...chosen.keys()]).toEqual([ada.id]);
    expect([...toggleToAdd(chosen, ada, 5).keys()]).toEqual([]);
  });

  it('chooses no more than there’s room for', () => {
    const full = toggleToAdd(none, ada, 1);
    expect(toggleToAdd(full, bo, 1)).toBe(full);
    expect(toggleToAdd(none, ada, 0)).toBe(none);
  });
});

describe('when the matches offer nobody', () => {
  /** The directory's answer so far: `items` listed, and whether it has more pages. */
  function directory(overrides: Partial<DirectoryState>): DirectoryState {
    return { ...initialDirectoryState, status: 'done', ...overrides };
  }
  const everyoneIn = [ada, bo];

  it('asks for the next page by itself while everyone listed is in the chat already', () => {
    expect(needsNextPage(directory({ items: everyoneIn, nextCursor: 'c2' }), 0)).toBe(true);
    // Someone shows, so scrolling asks; the last page; a page on its way.
    expect(needsNextPage(directory({ items: everyoneIn, nextCursor: 'c2' }), 1)).toBe(false);
    expect(needsNextPage(directory({ items: everyoneIn, nextCursor: null }), 0)).toBe(false);
    expect(needsNextPage(directory({ items: everyoneIn, nextCursor: 'c2', status: 'loading', request: 'load-more' }), 0)).toBe(false);
  });

  it('shows progress until every page has answered, not “no one matches”', () => {
    expect(noOneShown(directory({ status: 'loading' }), 'Design team')).toEqual({ kind: 'searching' });
    expect(noOneShown(directory({ query: { q: 'ada' }, items: everyoneIn, nextCursor: 'c2' }), 'Design team')).toEqual({ kind: 'searching' });
    expect(noOneShown(directory({ query: { q: 'ada' }, items: everyoneIn, nextCursor: 'c2', status: 'loading', request: 'load-more' }), 'Design team')).toEqual({
      kind: 'searching',
    });
  });

  it('says everyone who matches is in the chat already, once the last page has answered', () => {
    expect(noOneShown(directory({ query: { q: 'ada' }, items: everyoneIn }), 'Design team')).toEqual({
      kind: 'text',
      text: 'Everyone matching ‘ada’ is already in Design team.',
    });
    expect(noOneShown(directory({ items: everyoneIn }), 'Design team')).toEqual({ kind: 'text', text: 'Everyone is already in Design team.' });
  });

  it('says no one matches only when the directory found no one', () => {
    expect(noOneShown(directory({ query: { q: 'zed' } }), 'Design team')).toEqual({ kind: 'text', text: 'No one matches ‘zed’.' });
    expect(noOneShown(directory({}), 'Design team')).toEqual({ kind: 'text', text: 'No one to add yet.' });
  });

  it('gives the failure, of the search or of a next page', () => {
    const error: ApiError = { kind: 'network' };
    expect(noOneShown(directory({ query: { q: 'ada' }, status: 'error', error }), 'Design team')).toEqual({ kind: 'failed', error });
    // A next page asked for by itself failed: everyone listed so far is in the chat.
    expect(noOneShown(directory({ query: { q: 'ada' }, items: everyoneIn, nextCursor: 'c2', status: 'error', error, request: 'load-more' }), 'Design team')).toEqual({
      kind: 'failed',
      error,
    });
  });
});

describe('chosenText', () => {
  it('says what to do, how many are chosen, and when the group is full', () => {
    expect(chosenText(0, 10)).toBe('Choose the people to add.');
    expect(chosenText(2, 10)).toBe('2 chosen');
    expect(chosenText(3, 3)).toBe(`3 chosen. A group chat can have up to ${CHAT_LIMITS.maxMembers} people.`);
  });
});

describe('addLabel', () => {
  it('carries the count for screen readers', () => {
    expect(addLabel(0)).toBe('Add');
    expect(addLabel(1)).toBe('Add 1 person');
    expect(addLabel(3)).toBe('Add 3 people');
  });
});

describe('addRefusal', () => {
  it('gives the server’s reason about the people chosen', () => {
    const reason = 'Some of these people don’t exist or their accounts are deactivated.';
    expect(addRefusal(http(422, 'validation_failed', [{ field: 'userIds', message: reason }]))).toEqual({ title: 'No one was added', detail: reason });
    expect(addRefusal(http(422, 'validation_failed'))).toEqual({
      title: 'No one was added',
      detail: 'Some of these people can’t be added. Check the list and try again.',
    });
  });

  it('says when the reader is no longer one of its admins', () => {
    expect(addRefusal(http(403, 'forbidden'))).toEqual({ title: 'No one was added', detail: 'Only this group chat’s admins can add people to it.' });
  });

  it('says what went wrong otherwise', () => {
    expect(addRefusal({ kind: 'network' })).toEqual({ title: 'Can\'t reach the server', detail: 'Check your connection, then try again.' });
  });
});
