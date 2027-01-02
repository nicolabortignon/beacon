import type { ConversationMessage } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { ada, me, message, messageId, photo } from '../../test/chatFixtures';
import { checkedComposeMode, composeModeReducer, composerEdit, composerReply, pendingReplyOf, type ComposeMode } from './composeMode';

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
    const saving = composeModeReducer(editing, { type: 'saving' });
    expect(saving).toEqual({ kind: 'edit', messageId: messageId(2), saving: true });
    expect(composeModeReducer(saving, { type: 'save-failed' })).toEqual(editing);
    // Nothing to save while replying.
    const replying = composeModeReducer(idle, { type: 'reply', messageId: messageId(1) });
    expect(composeModeReducer(replying, { type: 'saving' })).toBe(replying);
  });

  it('goes back to writing a new message once sent, saved or cancelled', () => {
    expect(composeModeReducer({ kind: 'reply', messageId: messageId(1) }, { type: 'done' })).toEqual(idle);
    expect(composeModeReducer(idle, { type: 'done' })).toBe(idle);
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
