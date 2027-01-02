// Classifies link and image destinations after CommonMark has decoded their escapes and character
// references, so `javascript&colon;` is already `javascript:` here.

const ALLOWED_SCHEME = /^(?:https?|mailto):/i;
const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const MENTION_DESTINATION = new RegExp(`^user:${UUID}$`, 'i');
const ATTACHMENT_DESTINATION = new RegExp(`^attachment:${UUID}$`, 'i');

export type Destination =
  | { kind: 'mention'; userId: string }
  | { kind: 'link' }
  /**
   * One of the post's attachments, as an image places it (see parse.ts). A link to it renders as
   * its text, as any other scheme does.
   */
  | { kind: 'attachment'; attachmentId: string }
  /** Any other scheme, a relative URL or a fragment: the link renders as its text. */
  | { kind: 'text' };

export function classifyDestination(destination: string): Destination {
  const mention = MENTION_DESTINATION.exec(destination);
  if (mention?.[1] !== undefined) return { kind: 'mention', userId: mention[1].toLowerCase() };
  const attachment = ATTACHMENT_DESTINATION.exec(destination);
  if (attachment?.[1] !== undefined) return { kind: 'attachment', attachmentId: attachment[1].toLowerCase() };
  return ALLOWED_SCHEME.test(destination) ? { kind: 'link' } : { kind: 'text' };
}
