// Message bodies: Beacon Markdown parsed once per message, and the list's excerpt made from it.
// The parser is big, so the app frame (live chat events) loads this module only when a message
// arrives; the chat pages import it directly.

import {
  type Block,
  beaconMarkdownPlainText,
  CHAT_LIMITS,
  parseBeaconMarkdown
} from '@beacon/core';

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
