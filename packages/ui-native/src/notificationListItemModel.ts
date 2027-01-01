// Pure NotificationListItem logic (no React Native runtime imports, so it can be unit-tested in Node).

import { combinedLabel } from './componentModel';

export interface SummarySegment {
  readonly text: string;
  /** Names of people and things are bold; the action between them is regular. */
  readonly strong: boolean;
}

/**
 * The row's sentence in segments, "**Ada Lovelace** mentioned you in **Design**": the actor and the
 * target in bold around the action. Empty parts are skipped.
 */
export function notificationSummary(actorName: string, action: string, target: string | null | undefined): SummarySegment[] {
  const actor = actorName.trim();
  const verb = action.trim();
  const object = target?.trim() ?? '';
  const segments: SummarySegment[] = [];
  if (actor !== '') segments.push({ text: actor, strong: true });
  if (verb !== '') segments.push({ text: `${segments.length > 0 ? ' ' : ''}${verb}${object !== '' ? ' ' : ''}`, strong: false });
  if (object !== '') segments.push({ text: segments.length > 0 && verb === '' ? ` ${object}` : object, strong: true });
  return segments;
}

export interface NotificationLabelParts {
  readonly actorName: string;
  readonly action: string;
  readonly target?: string | null;
  readonly excerpt?: string | null;
  readonly time: string;
  readonly isUnread: boolean;
}

/**
 * One accessible name for the row, in reading order: "Unread, Ada Lovelace mentioned you in Design,
 * Can you check the draft?, 5 minutes ago". Read rows don't say so.
 */
export function notificationLabel({ actorName, action, target, excerpt, time, isUnread }: NotificationLabelParts): string {
  const sentence = notificationSummary(actorName, action, target)
    .map((segment) => segment.text)
    .join('');
  return combinedLabel([isUnread ? 'Unread' : null, sentence, excerpt, time]);
}
