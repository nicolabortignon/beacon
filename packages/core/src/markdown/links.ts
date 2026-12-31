// Classifies link destinations after CommonMark has decoded their escapes and character
// references, so `javascript&colon;` is already `javascript:` here.

const ALLOWED_SCHEME = /^(?:https?|mailto):/i;
const MENTION_DESTINATION = /^user:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export type Destination =
  | { kind: 'mention'; userId: string }
  | { kind: 'link' }
  /** Any other scheme, a relative URL or a fragment: the link renders as its text. */
  | { kind: 'text' };

export function classifyDestination(destination: string): Destination {
  const mention = MENTION_DESTINATION.exec(destination);
  if (mention?.[1] !== undefined) return { kind: 'mention', userId: mention[1].toLowerCase() };
  return ALLOWED_SCHEME.test(destination) ? { kind: 'link' } : { kind: 'text' };
}
