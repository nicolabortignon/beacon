import type { Comment, UserSummary } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { displayText, serializeSegments, type Segment } from '../composer/segments';
import {
  commentBarReducer,
  initialCommentBar,
  replyPrefill,
  replyTargetFor,
  replyingToLabel,
  type CommentBarAction,
  type CommentBarState,
} from './commentDraft';

const person = (n: number, name: string): UserSummary => ({ id: `01890a5d-ac96-774b-bcce-${String(n).padStart(12, '0')}`, displayName: name, jobTitle: null, department: null });
const ada = person(1, 'Ada Lovelace');
const grace = person(2, 'Grace Hopper');
const me = person(3, 'Katherine Johnson');

const comment = (id: string, author: UserSummary, overrides: Partial<Comment> = {}): Comment => ({
  id,
  postId: 'p-1',
  parentId: null,
  author,
  body: 'A comment',
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  replyCount: 0,
  reactions: { counts: { like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 }, total: 0, viewerReaction: null },
  viewer: { canEdit: false, canDelete: false, canReply: true, canReact: true },
  ...overrides,
});

const run = (state: CommentBarState, ...actions: CommentBarAction[]) => actions.reduce(commentBarReducer, state);
const typed = (text: string): CommentBarAction => ({ type: 'composer', action: { type: 'text', text } });
const text = (state: CommentBarState) => displayText(state.composer.segments);
const mention = (user: UserSummary): Segment => ({ kind: 'mention', userId: user.id, name: user.displayName });

describe('reply targets', () => {
  it('replies to a top-level comment under that comment', () => {
    expect(replyTargetFor(comment('c-1', ada))).toEqual({ parentId: 'c-1', commentId: 'c-1', author: ada });
  });

  it('replies to a reply under its parent, answering the reply’s author', () => {
    expect(replyTargetFor(comment('c-2', grace, { parentId: 'c-1' }))).toEqual({ parentId: 'c-1', commentId: 'c-2', author: grace });
  });

  it('says who is being answered', () => {
    expect(replyingToLabel(replyTargetFor(comment('c-1', ada)))).toBe('Replying to Ada Lovelace');
  });

  it('prefills a mention of the person being answered, followed by a space', () => {
    expect(replyPrefill(replyTargetFor(comment('c-1', ada)), me.id)).toEqual([mention(ada), { kind: 'text', text: ' ' }]);
  });

  it('prefills nothing when people answer themselves, or the author can’t be mentioned', () => {
    expect(replyPrefill(replyTargetFor(comment('c-1', me)), me.id)).toEqual([]);
    expect(replyPrefill(replyTargetFor(comment('c-1', { ...ada, id: 'not-a-uuid' })), me.id)).toEqual([]);
  });
});

describe('the comment bar', () => {
  const start = initialCommentBar;

  it('starts a reply with the prefilled mention, serialised as Beacon Markdown on send', () => {
    const state = run(start, { type: 'reply', comment: comment('c-2', grace, { parentId: 'c-1' }), selfId: me.id });
    expect(state.mode).toEqual({ kind: 'reply', target: { parentId: 'c-1', commentId: 'c-2', author: grace } });
    expect(text(state)).toBe('@Grace Hopper ');
    expect(serializeSegments(state.composer.segments)).toBe(`@[Grace Hopper](user:${grace.id}) `);
    // The caret goes after the mention, ready to type.
    expect(state.composer.forced?.selection).toEqual({ start: 14, end: 14 });
  });

  it('switches an untouched prefill to the new person when another reply is chosen', () => {
    const state = run(
      start,
      { type: 'reply', comment: comment('c-1', ada), selfId: me.id },
      { type: 'reply', comment: comment('c-5', grace), selfId: me.id },
    );
    expect(text(state)).toBe('@Grace Hopper ');
    expect(state.mode).toMatchObject({ kind: 'reply', target: { commentId: 'c-5' } });
  });

  it('keeps what the person wrote when they choose someone to reply to, adding the mention in front', () => {
    const state = run(start, typed('Agreed, nice work'), { type: 'reply', comment: comment('c-1', ada), selfId: me.id });
    expect(text(state)).toBe('@Ada Lovelace Agreed, nice work');
  });

  it('doesn’t mention someone twice', () => {
    const state = run(start, { type: 'reply', comment: comment('c-1', ada), selfId: me.id }, typed('@Ada Lovelace thanks!'), {
      type: 'reply',
      comment: comment('c-3', ada, { parentId: 'c-1' }),
      selfId: me.id,
    });
    expect(text(state)).toBe('@Ada Lovelace thanks!');
    expect(state.mode).toMatchObject({ kind: 'reply', target: { commentId: 'c-3' } });
  });

  it('takes an untouched prefill away when the reply is cancelled, and leaves anything written', () => {
    const untouched = run(start, { type: 'reply', comment: comment('c-1', ada), selfId: me.id }, { type: 'cancel' });
    expect(untouched.mode).toEqual({ kind: 'new' });
    expect(text(untouched)).toBe('');

    const written = run(start, { type: 'reply', comment: comment('c-1', ada), selfId: me.id }, typed('@Ada Lovelace yes'), { type: 'cancel' });
    expect(written.mode).toEqual({ kind: 'new' });
    expect(text(written)).toBe('@Ada Lovelace yes');
  });

  it('edits a comment with its mentions as mentions, and puts the earlier draft back when editing is cancelled', () => {
    const body = `Thanks @[Ada Lovelace](user:${ada.id})!`;
    const mine = comment('c-9', me, { body, viewer: { canEdit: true, canDelete: true, canReply: true, canReact: true } });
    const editing = run(start, { type: 'reply', comment: comment('c-1', grace), selfId: me.id }, typed('@Grace Hopper half-written'), { type: 'edit', comment: mine });
    expect(editing.mode).toEqual({ kind: 'edit', comment: mine });
    expect(editing.composer.segments).toEqual([{ kind: 'text', text: 'Thanks ' }, mention(ada), { kind: 'text', text: '!' }]);

    const back = run(editing, { type: 'cancel' });
    expect(back.mode).toMatchObject({ kind: 'reply', target: { commentId: 'c-1' } });
    expect(text(back)).toBe('@Grace Hopper half-written');
  });

  it('puts the earlier draft back once an edit is saved', () => {
    const mine = comment('c-9', me, { viewer: { canEdit: true, canDelete: true, canReply: true, canReact: true } });
    const state = run(start, typed('Half a thought'), { type: 'edit', comment: mine }, typed('A comment, edited'), { type: 'sent' });
    expect(state.mode).toEqual({ kind: 'new' });
    expect(text(state)).toBe('Half a thought');
    expect(state.stash).toBeNull();
  });

  it('empties after sending, back to a new comment', () => {
    const state = run(start, { type: 'reply', comment: comment('c-1', ada), selfId: me.id }, typed('@Ada Lovelace hi'), { type: 'sent' });
    expect(state).toMatchObject({ mode: { kind: 'new' }, stash: null });
    expect(text(state)).toBe('');
  });

  it('puts a failed comment back to edit, replacing the draft', () => {
    const segments: Segment[] = [mention(ada), { kind: 'text', text: ' see above' }];
    const target = replyTargetFor(comment('c-1', ada));
    const state = run(start, typed('something else'), { type: 'restore', segments, replyTo: target });
    expect(state.mode).toEqual({ kind: 'reply', target });
    expect(state.composer.segments).toEqual(segments);
  });
});
