import type { ConversationMessage } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { ada, me, message, messageId, photo } from '../../test/chatFixtures';
import { actionsWhileComposing, checkedComposeMode, composeModeReducer, composerEdit, composerReply, endedModeNotice, pendingReplyOf, type ComposeMode } from './composeMode';

const idle: ComposeMode = { kind: 'new' };
const byId = (...messages: ConversationMessage[]) => new Map(messages.map((entry) => [entry.id, entry]));

describe('composeModeReducer', () => {
  it('replies to a message, or edits one, one at a time', () => {
    const replying = composeModeReducer(idle, { type: 'reply', messageId: messageId(1) });
    expect(replying).toEqual({ kind: 'reply', messageId: messageId(1) });
    expect(composeModeReducer(replying, { type: 'edit', messageId: messageId(2) })).toEqual({ kind: 'edit', messageId: messageId(2), saving: false });
    expect(composeModeReducer(replying, { type: 'reply', messageId: messageId(3) })).toEqual({ kind: 'reply', messageId: messageId(3) });
  });

  it('shows an edit saving, and lets it be saved again when that fails', () => {
    const editing = composeModeReducer(idle, { type: 'edit', messageId: messageId(2) });
    const saving = composeModeReducer(editing, { type: 'saving', messageId: messageId(2) });
    expect(saving).toEqual({ kind: 'edit', messageId: messageId(2), saving: true });
    expect(composeModeReducer(saving, { type: 'save-failed', messageId: messageId(2) })).toEqual(editing);
    // Nothing to save while replying.
    const replying = composeModeReducer(idle, { type: 'reply', messageId: messageId(1) });
    expect(composeModeReducer(replying, { type: 'saving', messageId: messageId(1) })).toBe(replying);
  });

  it('goes back to writing a new message once sent, saved or cancelled', () => {
    expect(composeModeReducer({ kind: 'reply', messageId: messageId(1) }, { type: 'done' })).toEqual(idle);
    expect(composeModeReducer(idle, { type: 'done' })).toBe(idle);
    expect(composeModeReducer({ kind: 'edit', messageId: messageId(2), saving: true }, { type: 'saved', messageId: messageId(2) })).toEqual(idle);
  });

  it('ends only the edit a save belongs to, when it comes back', () => {
    // The edit was cancelled while its save was on its way, and the reader chose Reply since.
    const replying: ComposeMode = { kind: 'reply', messageId: messageId(1) };
    expect(composeModeReducer(replying, { type: 'saved', messageId: messageId(2) })).toBe(replying);
    expect(composeModeReducer(replying, { type: 'save-failed', messageId: messageId(2) })).toBe(replying);
    // Or started editing another message.
    const editingAnother: ComposeMode = { kind: 'edit', messageId: messageId(3), saving: false };
    expect(composeModeReducer(editingAnother, { type: 'saved', messageId: messageId(2) })).toBe(editingAnother);
    expect(composeModeReducer(editingAnother, { type: 'saving', messageId: messageId(2) })).toBe(editingAnother);
    const savingAnother: ComposeMode = { kind: 'edit', messageId: messageId(3), saving: true };
    expect(composeModeReducer(savingAnother, { type: 'save-failed', messageId: messageId(2) })).toBe(savingAnother);
  });
});

describe('actionsWhileComposing', () => {
  const all = { canReply: true, canReact: true, canEdit: true, canDelete: true, canReport: false };

  it('offers no Reply or Edit while a message is edited, so the edit can’t be lost to another', () => {
    expect(actionsWhileComposing(all, { kind: 'edit', messageId: messageId(1), saving: false })).toEqual({ ...all, canReply: false, canEdit: false });
    expect(actionsWhileComposing(all, { kind: 'edit', messageId: messageId(1), saving: true })).toEqual({ ...all, canReply: false, canEdit: false });
  });

  it('offers everything the message allows otherwise', () => {
    expect(actionsWhileComposing(all, idle)).toBe(all);
    expect(actionsWhileComposing(all, { kind: 'reply', messageId: messageId(1) })).toBe(all);
    expect(actionsWhileComposing({}, { kind: 'edit', messageId: messageId(1), saving: false })).toEqual({ canReply: false, canEdit: false });
  });
});

describe('checkedComposeMode', () => {
  it('stops replying to, or editing, a message that was deleted or isn’t there any more', () => {
    const replying: ComposeMode = { kind: 'reply', messageId: messageId(1) };
    expect(checkedComposeMode(replying, byId(message(1)))).toBe(replying);
    expect(checkedComposeMode(replying, byId(message(1, ada, { body: '', deletedAt: '2027-01-01T11:00:00Z' })))).toEqual(idle);
    expect(checkedComposeMode({ kind: 'edit', messageId: messageId(1), saving: false }, byId(message(2)))).toEqual(idle);
    expect(checkedComposeMode(idle, byId())).toBe(idle);
  });
});

describe('endedModeNotice', () => {
  const replying: ComposeMode = { kind: 'reply', messageId: messageId(1) };

  it('tells the reader when the message they were replying to was deleted (their text stays)', () => {
    expect(endedModeNotice(replying, byId(message(1, ada, { body: '', deletedAt: '2027-01-01T11:00:00Z' })))).toBe('The message you were replying to was deleted.');
    expect(endedModeNotice(replying, byId(message(1, ada, { body: '', removedByModerator: true })))).toBe('The message you were replying to was deleted.');
  });

  it('says nothing while the message is there, when it isn’t loaded any more, or for other modes', () => {
    expect(endedModeNotice(replying, byId(message(1)))).toBeNull();
    expect(endedModeNotice(replying, byId(message(2)))).toBeNull();
    expect(endedModeNotice(idle, byId(message(1)))).toBeNull();
    expect(endedModeNotice({ kind: 'edit', messageId: messageId(1), saving: false }, byId(message(1, me, { body: '', deletedAt: '2027-01-01T11:00:00Z' })))).toBeNull();
  });
});

describe('composerReply', () => {
  it('names who the reply answers, with what they said in plain text or what their attachments are', () => {
    const mode: ComposeMode = { kind: 'reply', messageId: messageId(1) };
    expect(composerReply(mode, byId(message(1, ada, { body: 'Lunch at **one**?' })), me.id)).toEqual({ key: messageId(1), authorName: 'Ada Lovelace', text: 'Lunch at one?' });
    expect(composerReply(mode, byId(message(1, ada, { body: '', attachments: [photo('m-1')] })), me.id)).toMatchObject({ text: 'Photo' });
    expect(composerReply(mode, byId(message(1, me)), me.id)).toMatchObject({ authorName: 'yourself' });
    expect(composerReply(idle, byId(message(1)), me.id)).toBeNull();
  });
});

describe('composerEdit', () => {
  it('puts the message’s own text in the field, and lets one with attachments be saved empty', () => {
    const mode: ComposeMode = { kind: 'edit', messageId: messageId(1), saving: true };
    expect(composerEdit(mode, byId(message(1, me, { body: 'Lunch at **one**?' })))).toEqual({ key: messageId(1), text: 'Lunch at **one**?', allowEmpty: false, isSaving: true });
    expect(composerEdit(mode, byId(message(1, me, { body: '', attachments: [photo('m-1')] })))).toMatchObject({ allowEmpty: true });
    expect(composerEdit(idle, byId(message(1)))).toBeNull();
  });
});

describe('pendingReplyOf', () => {
  it('is the message a reply being sent answers, with its quote to show meanwhile', () => {
    expect(pendingReplyOf({ kind: 'reply', messageId: messageId(1) }, byId(message(1, ada, { body: 'Lunch?' })))).toEqual({
      id: messageId(1),
      quote: { state: 'visible', id: messageId(1), author: ada, excerpt: 'Lunch?', attachmentCount: 0 },
    });
    expect(pendingReplyOf(idle, byId(message(1)))).toBeNull();
    expect(pendingReplyOf({ kind: 'reply', messageId: messageId(9) }, byId(message(1)))).toBeNull();
  });
});
