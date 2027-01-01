import {
  type Block,
  beaconMarkdownPlainText,
  CHAT_LIMITS,
  type Conversation,
  conversationTitle,
  parseBeaconMarkdown
} from '@beacon/core';
import {chatHref} from '../lib/links';
import {roleLine} from '../lib/people';
import {plural} from '../lib/format';
import type {ConversationItem} from '../ui/chat';

/**
 * A conversation's last message as the list shows it: "You: …" for the reader's own, the author's
 * name first in a group ("Priya Raman: …"), the excerpt alone from the other person in a
 * one-to-one. Nothing when there's no message, or it has no text.
 */
export function excerptLine(conversation: Conversation, readerId: string): string | undefined {
  const last = conversation.lastMessage;
  if (!last?.excerpt) return undefined;
  if (last.author.id === readerId) return `You: ${last.excerpt}`;
  if (conversation.kind === 'group') return `${last.author.displayName}: ${last.excerpt}`;
  return last.excerpt;
}

/** A one-to-one's other person (the one member listed), or undefined for a group. */
export function otherPerson(conversation: Conversation) {
  return conversation.kind === 'direct' ? conversation.members[0] : undefined;
}

/** A conversation as `ConversationList` shows it. */
export function conversationItem(conversation: Conversation, readerId: string): ConversationItem {
  return {
    id: conversation.id,
    name: conversationTitle(conversation),
    avatarId: otherPerson(conversation)?.user.id,
    excerpt: excerptLine(conversation, readerId),
    lastActivityAt: conversation.lastActivityAt,
    unreadCount: conversation.unreadCount,
    href: chatHref(conversation.id)
  };
}

/**
 * The line under a conversation's title: a one-to-one's job and department (or "Account
 * deactivated"), a group's number of people.
 */
export function conversationSubtitle(conversation: Conversation): string {
  const other = otherPerson(conversation);
  if (conversation.kind === 'group') return plural(conversation.memberCount, 'person', 'people');
  if (!other) return '';
  return other.active ? roleLine(other.user) : 'Account deactivated';
}

// Bodies are parsed once per message object, not on every render.
const parsed = new WeakMap<object, ParsedBody>();

export interface ParsedBody {
  blocks: Block[];
  /** Plain text, for accessible names, announcements and previews. */
  text: string;
}

/** `source.body` (Beacon Markdown) parsed, and its plain text. */
export function parsedBody(source: {body: string}): ParsedBody {
  const known = parsed.get(source);
  if (known) return known;
  const blocks = parseBeaconMarkdown(source.body);
  const body = {blocks, text: beaconMarkdownPlainText(blocks)};
  parsed.set(source, body);
  return body;
}

const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/u;

/**
 * A message's excerpt as the server makes it for the list: its plain text on one line, without
 * control characters or bidi embeddings, overrides and isolates, cut to 140 characters, the last
 * being "…". Null when no text is left.
 */
export function excerptOf(source: {body: string}): string | null {
  const kept: string[] = [];
  let space = false;
  for (const character of parsedBody(source).text) {
    if (/\s/u.test(character)) {
      space = true;
      continue;
    }
    if (/\p{Cc}/u.test(character) || BIDI_CONTROLS.test(character)) continue;
    if (space && kept.length > 0) kept.push(' ');
    space = false;
    kept.push(character);
    if (kept.length > CHAT_LIMITS.excerptMaxLength) break;
  }
  if (kept.length === 0) return null;
  if (kept.length <= CHAT_LIMITS.excerptMaxLength) return kept.join('');
  kept.length = CHAT_LIMITS.excerptMaxLength - 1;
  // A space or zero-width joiner would be left dangling before the ellipsis.
  while (kept.at(-1) === ' ' || kept.at(-1) === '\u200D') kept.pop();
  return `${kept.join('')}…`;
}
