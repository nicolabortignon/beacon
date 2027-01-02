// @vitest-environment jsdom
// Where the composer posts: the group it was opened for, the group picked from the person's groups,
// or the post being edited. The server calls are stand-ins that each test answers when it chooses.

import type { Group, GroupSummary, Page, Post } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, ApiResult } from '../api';
import { getGroup, getPost, listMyGroups } from '../groupsApi';
import { postPlaceholders, postViewer } from '../../test/fixtures';
import { useComposerTarget } from './useComposerTarget';

vi.mock('../groupsApi', () => ({ getGroup: vi.fn(), getPost: vi.fn(), listMyGroups: vi.fn() }));

const api = {} as ApiClient;

/** A promise the test resolves, inside act, when it wants the answer to arrive. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, answer: (value: T) => act(async () => resolve(value)) };
}

const group = (id: string, canPost = true): Group => ({
  id,
  name: `Group ${id}`,
  privacy: 'open',
  posting: 'members',
  isCompany: false,
  archivedAt: null,
  memberCount: 3,
  lastPostAt: null,
  viewerRole: 'member',
  viewerCanPost: canPost,
  description: '',
  createdAt: '',
  viewer: {
    pendingRequest: false,
    canPost,
    canEdit: false,
    canArchive: false,
    canManageMembers: false,
    canChangeRoles: false,
    canJoin: false,
    canRequest: false,
    canLeave: true,
    isRequired: false,
  },
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useComposerTarget', () => {
  it('ends on the group picked last, whichever answer arrives first', async () => {
    const mine = deferred<ApiResult<Page<GroupSummary>>>();
    vi.mocked(listMyGroups).mockReturnValue(mine.promise);
    const answers = new Map<string, ReturnType<typeof deferred<ApiResult<Group>>>>();
    vi.mocked(getGroup).mockImplementation((_api, id) => {
      const answer = deferred<ApiResult<Group>>();
      answers.set(id, answer);
      return answer.promise;
    });
    const { result } = renderHook(() => useComposerTarget({ api, postId: null, groupId: null, onPostLoaded: () => undefined }));
    expect(result.current.target).toEqual({ kind: 'choose' });
    // Picks the person's groups didn't list (here, none): each asks for the group.
    await mine.answer({ ok: true, data: { items: [], nextCursor: null } });

    act(() => {
      result.current.chooseGroup('a');
    });
    act(() => {
      result.current.chooseGroup('b');
    });
    await answers.get('b')!.answer({ ok: true, data: group('b') });
    await answers.get('a')!.answer({ ok: true, data: group('a') });

    expect(result.current.target).toMatchObject({ kind: 'ready', group: { id: 'b' }, allowed: true });
  });

  it('lists only groups the person can post in, and picks one without asking again', async () => {
    const archived: GroupSummary = { ...group('c'), archivedAt: '2026-12-31T00:00:00Z' };
    vi.mocked(listMyGroups).mockResolvedValue({ ok: true, data: { items: [group('a'), group('b', false), archived], nextCursor: null } });
    const { result } = renderHook(() => useComposerTarget({ api, postId: null, groupId: null, onPostLoaded: () => undefined }));
    await act(async () => undefined);
    expect(result.current.myGroups?.map((listed) => listed.id)).toEqual(['a']);
    act(() => {
      result.current.chooseGroup('a');
    });
    expect(result.current.target).toEqual({ kind: 'ready', group: { id: 'a', name: 'Group a', privacy: 'open' }, allowed: true, notAllowed: null });
    expect(getGroup).not.toHaveBeenCalled();
  });

  it('says why the person can’t post in the group they opened it for', async () => {
    const answer = deferred<ApiResult<Group>>();
    vi.mocked(getGroup).mockReturnValue(answer.promise);
    const { result } = renderHook(() => useComposerTarget({ api, postId: null, groupId: 'a', onPostLoaded: () => undefined }));
    expect(result.current.target).toEqual({ kind: 'loading' });
    await answer.answer({ ok: true, data: { ...group('a', false), posting: 'admins' } });
    expect(result.current.target).toMatchObject({ kind: 'ready', allowed: false, notAllowed: 'Only admins and moderators can post in this group.' });
  });

  it('hands over the post being edited, and posts it back to its own group', async () => {
    const post: Post = {
      id: 'p-1',
      group: { id: 'a', name: 'Group a', privacy: 'open' },
      author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
      body: 'Hello',
      createdAt: '',
      editedAt: null,
      pinned: false,
      ...postPlaceholders(),
      viewer: postViewer({ canEdit: true, canDelete: true }),
    };
    vi.mocked(getPost).mockResolvedValue({ ok: true, data: post });
    const onPostLoaded = vi.fn();
    const { result } = renderHook(() => useComposerTarget({ api, postId: 'p-1', groupId: null, onPostLoaded }));
    await act(async () => undefined);
    expect(onPostLoaded).toHaveBeenCalledWith(post);
    expect(result.current.target).toMatchObject({ kind: 'ready', group: { id: 'a' }, allowed: true, notAllowed: null });
  });
});
