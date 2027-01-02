// The chat outbox, without React: messages the reader sends, shown at once as "Sending…", sent one at
// a time per conversation in the order written, each exactly once. Every message has its own
// Idempotency-Key, which "Try again" sends again (with the same attachments and the same message it
// replies to), so a send whose answer was lost comes back as the message it created instead of a
// second one. A reply whose quoted message was deleted as it went loses its quote, so "Try again"
// sends it without. A message's attachments are
// uploads the composer finished; the outbox keeps them with it, to send and to show. One store for
// the whole app, so a message keeps going (or stays "Not sent") when the reader leaves the
// conversation. Signing out clears it. It isn't kept when the app is closed (see
// docs/plans/2027-01-01-avior-chat-mobile.md). Pure apart from the injected send, so it can be
// unit-tested in Node.

import type { Attachment, AttachmentInput, ConversationMessage, ConversationMessageQuote } from '@beacon/core';
import type { ApiClient, ApiError, ApiResult } from '../api';
import { isKeyRejected } from '../composer/submission';
import { newIdempotencyKey } from '../idempotency';
import { apiErrorMessage, retryAfterText, type ErrorMessage } from '../messages';
import { attachmentInputsOf } from './attachments';
import { sendMessage } from './chatApi';

export interface OutboxEntry {
  /** Its id in the thread until the server's message takes its place. */
  readonly localId: string;
  readonly conversationId: string;
  /** `''` for a message of attachments only. */
  readonly body: string;
  /**
   * Its attachments, in order, each image with its description: uploads the composer finished, which
   * the server attaches once the message is sent. `[]` for none.
   */
  readonly attachments: readonly Attachment[];
  /** The message it replies to (Bellatrix): sent as `replyToId` on every try. Left out when it answers none. */
  readonly replyTo?: PendingReply;
  /** Sent as `Idempotency-Key`, the same on every try. */
  readonly key: string;
  /** When it was written (ISO 8601). */
  readonly createdAt: string;
  /** `sending` covers waiting for the messages before it. */
  readonly status: 'sending' | 'failed';
  /** Why the last try failed; null while sending. */
  readonly failure: ChatSendFailure | null;
}

/** The message a pending reply answers: its ID, to send, and its quote as the reader saw it, to show. */
export interface PendingReply {
  readonly id: string;
  readonly quote: ConversationMessageQuote;
}

export interface ChatSendFailure {
  /** Why, in a sentence or two: "You’re sending messages quickly. Try again in 20 seconds." The web's words. */
  readonly reason: string;
  /**
   * Trying again can help: the message didn't reach the server, or the server was busy. When false,
   * the server turned it down for a reason ("Try again" then offers to delete it).
   */
  readonly retryable: boolean;
  /** The reader may no longer send here (`403`): the conversation is worth fetching again. */
  readonly forbidden: boolean;
  /**
   * The message a reply answers was deleted as it went (`422` on `replyToId`): the outbox drops its
   * quote, so trying again sends it without. Left out otherwise.
   */
  readonly dropsReply?: true;
  readonly error: ApiError;
}

/** The heading for a message that wasn't sent, as the web's toast starts. */
export const SEND_FAILED_TITLE = 'Your message wasn’t sent';

/** Said when the message being replied to is deleted before Send: the reply bar closes, and the text stays. */
export const REPLY_TARGET_DELETED = 'The message you were replying to was deleted.';

/** Why a reply wasn't sent when the message it answers was deleted as it went; its quote is dropped. */
export const REPLY_TARGET_GONE_REASON = `${REPLY_TARGET_DELETED} Try again to send yours without the quote.`;

/** What screen readers hear when a message isn't sent: "Your message wasn’t sent. " and why. */
export function sendFailedAnnouncement(failure: ChatSendFailure): string {
  return `${SEND_FAILED_TITLE}. ${failure.reason}`;
}

function sentence({ title, detail }: ErrorMessage): string {
  return `${title}. ${detail}`;
}

/** Why a message wasn't sent, and whether trying again can help. The same words as the web app. */
export function chatSendFailure(error: ApiError): ChatSendFailure {
  const failure = (reason: string, retryable: boolean, forbidden = false): ChatSendFailure => ({ reason, retryable, forbidden, error });
  if (error.kind !== 'http') return failure(sentence(apiErrorMessage(error)), true);
  if (error.code === 'rate_limited' || error.status === 429) return failure(`You’re sending messages quickly. ${retryAfterText(error.retryAfterSeconds)}`, true);
  if (error.status >= 500) return failure(sentence(apiErrorMessage(error)), true);
  switch (error.code) {
    case 'validation_failed': {
      // The body's problem first, then its attachments' (`attachments`, or `attachments[1].id`), then
      // the reply's: the message it answers was deleted as it went, so the quote goes.
      const problem =
        error.fieldErrors.find((entry) => entry.field === 'body') ??
        error.fieldErrors.find((entry) => entry.field === 'attachments' || entry.field.startsWith('attachments['));
      if (problem === undefined && error.fieldErrors.some((entry) => entry.field === 'replyToId')) return { ...failure(REPLY_TARGET_GONE_REASON, false), dropsReply: true };
      return failure(problem?.message ?? sentence(apiErrorMessage(error)), false);
    }
    case 'forbidden':
      return failure('You can’t send messages in this conversation.', false, true);
    case 'not_found':
      return failure('This conversation isn’t available any more.', false);
    default:
      return failure(sentence(apiErrorMessage(error)), false);
  }
}

export interface SentMessage {
  readonly localId: string;
  readonly conversationId: string;
  readonly message: ConversationMessage;
}

export interface FailedMessage {
  readonly entry: OutboxEntry;
  readonly failure: ChatSendFailure;
}

export interface Outbox {
  /** Every message waiting or failed, in the order written. The same array until something changes. */
  readonly snapshot: () => readonly OutboxEntry[];
  /** Called whenever the snapshot changes. Returns the unsubscribe function. */
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Adds the message, with its attachments (uploads finished in the composer) and the message it
   * replies to, and sends it when the ones before it in its conversation have gone. Returns its local id.
   */
  readonly send: (api: ApiClient, conversationId: string, body: string, attachments?: readonly Attachment[], replyTo?: PendingReply | null) => string;
  /** Sends a failed message again, with its key, attachments and reply. */
  readonly retry: (api: ApiClient, localId: string) => void;
  /** Takes a failed message away, returning it (its uploads are no longer needed); null when it isn't a failed one. */
  readonly discard: (localId: string) => OutboxEntry | null;
  /** Called when the server has the message: it takes the pending one's place. */
  readonly onSent: (listener: (sent: SentMessage) => void) => () => void;
  /** Called when a try fails. */
  readonly onFailed: (listener: (failed: FailedMessage) => void) => () => void;
  /** Signed out: the messages were someone else's, and answers still on their way are ignored. */
  readonly clear: () => void;
}

export interface OutboxOptions {
  readonly send?: (
    api: ApiClient,
    conversationId: string,
    body: string,
    key: string,
    attachments: readonly AttachmentInput[],
    replyToId: string | null,
  ) => Promise<ApiResult<ConversationMessage>>;
  readonly newKey?: () => string;
  readonly now?: () => number;
}

export function createOutbox(options: OutboxOptions = {}): Outbox {
  const sendRequest = options.send ?? sendMessage;
  const newKey = options.newKey ?? (() => newIdempotencyKey());
  const now = options.now ?? Date.now;

  let entries: readonly OutboxEntry[] = [];
  // Bumped by clear(), so answers to requests made before it are ignored.
  let generation = 0;
  // Conversations with a message on its way to the server.
  const inFlight = new Set<string>();
  const listeners = new Set<() => void>();
  const sentListeners = new Set<(sent: SentMessage) => void>();
  const failedListeners = new Set<(failed: FailedMessage) => void>();

  const write = (next: readonly OutboxEntry[]) => {
    entries = next;
    for (const listener of [...listeners]) listener();
  };
  const update = (localId: string, change: (entry: OutboxEntry) => OutboxEntry) =>
    write(entries.map((entry) => (entry.localId === localId ? change(entry) : entry)));

  /** Sends the next message waiting in the conversation, unless one is on its way. */
  function drain(api: ApiClient, conversationId: string) {
    if (inFlight.has(conversationId)) return;
    const next = entries.find((entry) => entry.conversationId === conversationId && entry.status === 'sending');
    if (next === undefined) return;
    inFlight.add(conversationId);
    const started = generation;
    void attempt(api, next).then(() => {
      if (started !== generation) return;
      inFlight.delete(conversationId);
      drain(api, conversationId);
    });
  }

  async function attempt(api: ApiClient, entry: OutboxEntry) {
    const started = generation;
    let key = entry.key;
    const attachments = attachmentInputsOf(entry.attachments);
    const replyToId = entry.replyTo?.id ?? null;
    let result = await sendRequest(api, entry.conversationId, entry.body, key, attachments, replyToId);
    if (started !== generation) return;
    if (!result.ok && isKeyRejected(result.error)) {
      // Used before for another message (it can't be this one's: the body, attachments and reply are the same): a new key.
      key = newKey();
      update(entry.localId, (current) => ({ ...current, key }));
      result = await sendRequest(api, entry.conversationId, entry.body, key, attachments, replyToId);
      if (started !== generation) return;
    }
    if (result.ok) {
      const { data: message } = result;
      write(entries.filter((current) => current.localId !== entry.localId));
      for (const listener of [...sentListeners]) listener({ localId: entry.localId, conversationId: entry.conversationId, message });
      return;
    }
    const failure = chatSendFailure(result.error);
    update(entry.localId, (current) => ({ ...(failure.dropsReply === true ? withoutReply(current) : current), status: 'failed', failure }));
    const failed = entries.find((current) => current.localId === entry.localId);
    if (failed !== undefined) for (const listener of [...failedListeners]) listener({ entry: failed, failure });
  }

  return {
    snapshot: () => entries,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send: (api, conversationId, body, attachments = [], replyTo = null) => {
      const key = newKey();
      const localId = `local-${key}`;
      const reply = replyTo === null ? {} : { replyTo };
      write([
        ...entries,
        { localId, conversationId, body, attachments, ...reply, key, createdAt: new Date(now()).toISOString(), status: 'sending', failure: null },
      ]);
      drain(api, conversationId);
      return localId;
    },
    retry: (api, localId) => {
      const entry = entries.find((current) => current.localId === localId);
      if (entry === undefined || entry.status !== 'failed') return;
      // It goes after any still waiting, as if written again now; its key stays.
      write([...entries.filter((current) => current.localId !== localId), { ...entry, status: 'sending', failure: null }]);
      drain(api, entry.conversationId);
    },
    discard: (localId) => {
      const entry = entries.find((current) => current.localId === localId && current.status === 'failed');
      if (entry === undefined) return null;
      write(entries.filter((current) => current.localId !== localId));
      return entry;
    },
    onSent: (listener) => {
      sentListeners.add(listener);
      return () => {
        sentListeners.delete(listener);
      };
    },
    onFailed: (listener) => {
      failedListeners.add(listener);
      return () => {
        failedListeners.delete(listener);
      };
    },
    clear: () => {
      generation += 1;
      inFlight.clear();
      if (entries.length > 0) write([]);
    },
  };
}

function withoutReply(entry: OutboxEntry): OutboxEntry {
  const { replyTo: _dropped, ...rest } = entry;
  return rest;
}

/** The app's one outbox. */
export const chatOutbox: Outbox = createOutbox();

/** A conversation's messages in the outbox, in the order written. */
export function pendingIn(entries: readonly OutboxEntry[], conversationId: string): readonly OutboxEntry[] {
  return entries.filter((entry) => entry.conversationId === conversationId);
}
