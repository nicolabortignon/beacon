// Message bodies: Beacon Markdown parsed once per message, and the list's excerpt of each. The
// parser is big, so the app frame (live chat events) loads this module only when a message
// arrives; the chat pages import it directly.

import {
  type Block,
  beaconMarkdownPlainText,
  chatExcerpt,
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

/**
 * A message's excerpt for the list, exactly as the server makes it (`chatExcerpt`): its lines
 * joined with " · ", at most 140 characters. Null when no text is left.
 */
export function excerptOf(source: {body: string}): string | null {
  return chatExcerpt(source.body);
}
