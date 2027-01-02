import { CHAT_LIMITS, type ApiErrorCode, type UserSummary } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { ada, bo, cy, me, member } from '../../test/chatFixtures';
import type { ApiError } from '../api';
import {
  HISTORY_HELP,
  HISTORY_LABEL,
  HISTORY_OPTIONS,
  addLabel,
  addRefusal,
  addedCount,
  addedText,
  chosenText,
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

describe('addedCount', () => {
  const before = new Set([me.id, ada.id]);

  it('counts the people this addition added, from the server’s answer', () => {
    const answer = [member(me), member(ada), member(bo, { history: 'shared', addedBy: me }), member(cy, { history: 'shared', addedBy: me })];
    expect(addedCount([bo.id, cy.id], answer, before, me.id)).toBe(2);
  });

  it('leaves out people already in it, or added by someone else meanwhile', () => {
    const answer = [member(me), member(ada), member(bo, { history: 'since_joining', addedBy: ada }), member(cy, { history: 'since_joining', addedBy: me })];
    expect(addedCount([ada.id, bo.id, cy.id], answer, before, me.id)).toBe(1);
  });

  it('counts someone the answer doesn’t say who added as added', () => {
    expect(addedCount([bo.id], [member(me), member(bo, { history: 'since_joining', addedBy: null })], before, me.id)).toBe(1);
  });
});

describe('addedText', () => {
  it('says who was added, and that they can read the history when it was shared', () => {
    expect(addedText(3, 'Launch crew', false)).toBe('Added 3 people to Launch crew.');
    expect(addedText(1, 'Launch crew', undefined)).toBe('Added 1 person to Launch crew.');
    expect(addedText(3, 'Launch crew', true)).toBe('Added 3 people to Launch crew. They can read the chat’s history.');
  });

  it('says so when nobody needed adding', () => {
    expect(addedText(0, 'Launch crew', true)).toBe('Everyone you chose is already in Launch crew.');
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
