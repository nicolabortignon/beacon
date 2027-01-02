import {
  type Attachment,
  type AttachmentInput,
  type ConversationMessage,
  type ConversationMessageQuote,
  IDEMPOTENCY_KEY_HEADER,
  type SendMessageRequest
} from '@beacon/core';
import {notifyManager, type QueryClient, queryOptions} from '@tanstack/react-query';
import {chatApi, chatKeys} from '../lib/chat';
import {errorMessage} from '../lib/errors';
import {formatWait} from '../lib/format';
import {problemOf} from '../lib/http';
import {deleteUpload} from '../lib/mediaApi';
import {notificationKeys} from '../lib/notifications';
import {newIdempotencyKey} from '../lib/posts';
import {sendAsMutation} from '../lib/sendAsMutation';
import {toast} from '../lib/toast';
import {writeOverFetches} from '../posts/engagement/cacheWrites';
import {addMessage, isConversationShown, loadExcerpt, messageArrived} from './chatCache';

/** A message the reader wrote that the server hasn't taken yet: on its way, or failed. */
export interface OutboxEntry {
  /** Stays the same while it's retried: the thread's key for it. */
  id: string;
  /** The Idempotency-Key it goes with, so a retry after a lost answer can't send it twice. */
  key: string;
  body: string;
  /**
   * Its images and files, in order: the reader's uploads, as the server described them, with the
   * descriptions given. Shown while it's on its way, and sent with it each time.
   */
  attachments: readonly Attachment[];
  /**
   * The message it answers, as the reader saw it when they replied: its ID goes with it each
   * time, and its quote shows while it's on its way.
   */
  replyTo?: ConversationMessageQuote | null;
  /** When it was written, shown until the server's time replaces it. */
  createdAt: string;
  status: 'sending' | 'failed';
}

const NO_ENTRIES: readonly OutboxEntry[] = [];

/**
 * A conversation's outbox, which only this tab knows: it lives in the query cache, so it survives
 * leaving the page and goes at sign-out with everything else, but it's never fetched (its
 * "fetch" reads what's cached), and lib/queryClient.ts keeps it while the tab is open.
 */
export function outboxQuery(queryClient: QueryClient, conversationId: string) {
  const queryKey = chatKeys.outbox(conversationId);
  return queryOptions({
    queryKey,
    queryFn: () => queryClient.getQueryData<readonly OutboxEntry[]>(queryKey) ?? NO_ENTRIES,
    initialData: NO_ENTRIES,
    staleTime: Infinity
  });
}

function entries(queryClient: QueryClient, conversationId: string): readonly OutboxEntry[] {
  return queryClient.getQueryData(chatKeys.outbox(conversationId)) ?? NO_ENTRIES;
}

function writeEntries(
  queryClient: QueryClient,
  conversationId: string,
  change: (entries: readonly OutboxEntry[]) => readonly OutboxEntry[]
) {
  const key = chatKeys.outbox(conversationId);
  queryClient.setQueryData(key, change(entries(queryClient, conversationId)));
}

function updateEntry(
  queryClient: QueryClient,
  conversationId: string,
  id: string,
  change: Partial<OutboxEntry>
) {
  writeEntries(queryClient, conversationId, list =>
    list.map(entry => (entry.id === id ? {...entry, ...change} : entry))
  );
}

// Each conversation's sends, one after another, so the server numbers them in the order written.
const queues = new WeakMap<QueryClient, Map<string, Promise<void>>>();

function enqueue(queryClient: QueryClient, conversationId: string, task: () => Promise<void>) {
  let byConversation = queues.get(queryClient);
  if (!byConversation) {
    byConversation = new Map();
    queues.set(queryClient, byConversation);
  }
  const next = (byConversation.get(conversationId) ?? Promise.resolve()).then(task);
  byConversation.set(conversationId, next);
  return next;
}

/**
 * Sends a message, with the reader's uploaded `attachments` (with them, `body` may be `''`) and,
 * for a reply, the quote of the message it answers (`replyTo`, as the reader saw it): it shows at
 * once, as "Sending…", after the conversation's messages; the server's message takes its place
 * once it answers. If it fails, it stays as "Not sent", with a toast saying why, for
 * `retryMessage`, which sends all of it again. Resolves once it has settled.
 */
export function sendMessage(
  queryClient: QueryClient,
  conversationId: string,
  body: string,
  attachments: readonly Attachment[] = [],
  {replyTo = null}: {replyTo?: ConversationMessageQuote | null} = {}
): Promise<void> {
  const key = newIdempotencyKey();
  const entry: OutboxEntry = {
    id: `outbox:${key}`,
    key,
    body,
    attachments,
    ...(replyTo ? {replyTo} : {}),
    createdAt: new Date().toISOString(),
    status: 'sending'
  };
  writeEntries(queryClient, conversationId, list => [...list, entry]);
  return enqueue(queryClient, conversationId, () => deliver(queryClient, conversationId, entry.id));
}

/**
 * Sends a failed message again, with the same key: if the server got it after all, it's sent once.
 */
export function retryMessage(
  queryClient: QueryClient,
  conversationId: string,
  id: string
): Promise<void> {
  const entry = entries(queryClient, conversationId).find(candidate => candidate.id === id);
  if (entry?.status !== 'failed') return Promise.resolve();
  updateEntry(queryClient, conversationId, id, {status: 'sending'});
  return enqueue(queryClient, conversationId, () => deliver(queryClient, conversationId, id));
}

/**
 * Takes a failed message out of the outbox, for good: one the server refused (a file it won't
 * attach, say) would be refused again. Its uploads are deleted, as best it can, without waiting:
 * the server deletes only those no message has, so one that went after all keeps its own.
 * Whether it was there to take out; a message on its way stays.
 */
export function discardMessage(
  queryClient: QueryClient,
  conversationId: string,
  id: string
): boolean {
  const entry = entries(queryClient, conversationId).find(candidate => candidate.id === id);
  if (entry?.status !== 'failed') return false;
  writeEntries(queryClient, conversationId, list => list.filter(item => item.id !== id));
  for (const attachment of entry.attachments) void deleteUpload(attachment.id).catch(() => {});
  return true;
}

/** Why a reply wasn't sent when the message it answers has gone, and what Try again does. */
const REFUSED_QUOTE =
  'The message you were replying to was deleted. Try again to send it without the quote.';

/**
 * The server refused a reply only for the message it answers (deleted since, or out of reach):
 * nothing else about it was wrong.
 */
function isRefusedQuote(error: unknown): boolean {
  const problem = problemOf(error);
  if (problem?.code !== 'validation_failed') return false;
  const fields = Object.keys(problem.fieldErrors);
  return fields.length > 0 && fields.every(field => field === 'replyToId');
}

/** The server refused the key because it went with another message. */
function isReusedKey(error: unknown): boolean {
  const problem = problemOf(error);
  return problem?.status === 422 && IDEMPOTENCY_KEY_HEADER in problem.fieldErrors;
}

/**
 * What the server is sent for `entry`, the same each time: its attachments by ID, descriptions for
 * images only, and the ID of the message it answers.
 */
function requestOf(entry: OutboxEntry): SendMessageRequest {
  const replyToId = entry.replyTo?.id;
  const reply = replyToId ? {replyToId} : {};
  if (entry.attachments.length === 0) return {body: entry.body, ...reply};
  const attachments = entry.attachments.map(
    ({id, kind, altText}): AttachmentInput => (kind === 'image' ? {id, altText} : {id})
  );
  return {body: entry.body, attachments, ...reply};
}

async function deliver(queryClient: QueryClient, conversationId: string, id: string) {
  const entry = entries(queryClient, conversationId).find(candidate => candidate.id === id);
  if (!entry) return;
  const request = requestOf(entry);
  const attempt = (key: string) =>
    sendAsMutation(queryClient, () => chatApi.send(conversationId, request, key));
  let message: ConversationMessage;
  try {
    try {
      message = await attempt(entry.key);
    } catch (error) {
      if (!isReusedKey(error)) throw error;
      // Once, with a key of its own.
      const key = newIdempotencyKey();
      updateEntry(queryClient, conversationId, id, {key});
      message = await attempt(key);
    }
  } catch (error) {
    if (isRefusedQuote(error)) {
      // The message it answers was deleted before it went: it would be refused again, so it
      // loses the quote, and Try again sends the text (and files) as a message of its own.
      updateEntry(queryClient, conversationId, id, {status: 'failed', replyTo: null});
      toast('negative', `Your message wasn’t sent. ${REFUSED_QUOTE}`);
      return;
    }
    updateEntry(queryClient, conversationId, id, {status: 'failed'});
    toast('negative', `Your message wasn’t sent. ${sendRefusal(error, entry.attachments)}`);
    return;
  }
  const excerpt = await loadExcerpt(message);
  const messages = [{queryKey: chatKeys.messages(conversationId), exact: true}];
  await writeOverFetches(queryClient, messages, () => {
    let badgeMayChange = false;
    notifyManager.batch(() => {
      addMessage(queryClient, message);
      writeEntries(queryClient, conversationId, list => list.filter(item => item.id !== id));
      badgeMayChange = messageArrived(queryClient, message, {
        isOwn: true,
        isShown: isConversationShown(queryClient, conversationId),
        excerpt
      });
    });
    if (badgeMayChange) {
      void queryClient.invalidateQueries({queryKey: notificationKeys.unreadCounts()});
    }
  });
}

/** `attachments[2].id` or `attachments[2].altText`: which of the message's files, from 0. */
const ATTACHMENT_FIELD = /^attachments\[(\d+)\]\./;

/**
 * Why a message wasn't sent, for the reader: the server's own words about its text or files,
 * naming the file it refused ("report.pdf couldn't be attached. …") from the message's
 * `attachments`, in the order sent.
 */
export function sendRefusal(error: unknown, attachments: readonly Attachment[] = []): string {
  const problem = problemOf(error);
  if (problem?.code === 'rate_limited') {
    return `You’re sending messages quickly. Try again ${formatWait(problem.retryAfterSeconds)}.`;
  }
  const fields = problem?.fieldErrors ?? {};
  if (problem?.code === 'validation_failed' && fields.body) return fields.body;
  const refused = Object.entries(fields).find(([name]) => name.startsWith('attachments'));
  if (problem?.code === 'validation_failed' && refused) {
    const [name, reason] = refused;
    const position = ATTACHMENT_FIELD.exec(name)?.[1];
    const file = position === undefined ? undefined : attachments[Number(position)];
    return file ? `${file.name} couldn’t be attached. ${reason}` : reason;
  }
  return errorMessage(error, {
    forbidden: 'You can’t send messages in this conversation.',
    not_found: 'This conversation isn’t available any more.'
  });
}
