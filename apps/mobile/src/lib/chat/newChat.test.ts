import type { UserSummary } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { ada, bo, directConversation, groupConversation } from '../../test/chatFixtures';
import { createApiClient, type ApiError, type ApiFetch } from '../api';
import { MAX_OTHERS, chosenText, nameError, startChat, startLabel, toggleChosen } from './newChat';

describe('choosing people', () => {
  it('adds and takes away, up to 249 besides the reader', () => {
    const one = toggleChosen(new Map(), ada);
    expect([...one.keys()]).toEqual(['u-ada']);
    expect([...toggleChosen(one, bo).keys()]).toEqual(['u-ada', 'u-bo']);
    expect(toggleChosen(one, ada).size).toBe(0);

    const full = new Map<string, UserSummary>(Array.from({ length: MAX_OTHERS }, (_, index) => [`u-${index}`, { ...ada, id: `u-${index}` }]));
    expect(MAX_OTHERS).toBe(249);
    expect(toggleChosen(full, bo)).toBe(full);
    expect(toggleChosen(full, { ...ada, id: 'u-0' }).size).toBe(MAX_OTHERS - 1);
  });

  it('words the button and the line under the search for what’s chosen', () => {
    expect(startLabel(1)).toBe('Start chat');
    expect(startLabel(2)).toBe('Start group chat');
    expect(chosenText(0)).toBe('Choose one person, or more for a group chat.');
    expect(chosenText(3)).toBe('3 chosen');
    expect(chosenText(MAX_OTHERS)).toBe('A group chat can have up to 250 people, you included.');
  });
});

describe('startChat', () => {
  function client(body: unknown) {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: 201, headers: { get: () => null }, text: async () => JSON.stringify(body) }));
    return { fetch, api: createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok', fetch }) };
  }

  it('opens the one-to-one for one person', async () => {
    const { fetch, api } = client(directConversation());
    expect(await startChat(api, ['u-ada'], 'ignored')).toEqual({ ok: true, data: directConversation() });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/conversations/direct');
  });

  it('makes a group for more', async () => {
    const { fetch, api } = client(groupConversation());
    await startChat(api, ['u-ada', 'u-bo'], 'Design team');
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/conversations');
    expect(JSON.parse(fetch.mock.calls[0]![1].body!)).toEqual({ memberIds: ['u-ada', 'u-bo'], name: 'Design team' });
  });
});

describe('nameError', () => {
  it('takes the server’s words about the name, and nothing else', () => {
    const error = (field: string): ApiError => ({
      kind: 'http',
      status: 422,
      code: 'validation_failed',
      title: null,
      detail: null,
      fieldErrors: [{ field, message: 'Use 80 characters or fewer.' }],
      retryAfterSeconds: null,
    });
    expect(nameError(error('name'))).toBe('Use 80 characters or fewer.');
    expect(nameError(error('memberIds'))).toBeUndefined();
    expect(nameError({ kind: 'network' })).toBeUndefined();
  });
});
