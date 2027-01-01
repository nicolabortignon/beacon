import {POLL_LIMITS, type PollInput} from '@beacon/core';
import {hasVisibleCharacter} from '../../lib/text';

// A poll being written in the composer, its checks (the server's rules, in its terms where it has
// them), and the `poll` a new post sends. Nothing here renders; see PollBuilder.tsx.

export type PollClosing = 'never' | '1d' | '3d' | '1w' | 'custom';

export interface PollDraftOption {
  /** Stays with the option while others are added and removed. */
  key: string;
  text: string;
}

export interface PollDraft {
  options: PollDraftOption[];
  multipleChoice: boolean;
  closing: PollClosing;
  /** For `custom`: the chosen time (RFC 3339), or null until one is chosen. */
  closesAt: string | null;
}

export interface PollDraftErrors {
  /** One for each option: what's wrong with it, or null. */
  options: (string | null)[];
  closesAt: string | null;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const PRESETS: Record<Exclude<PollClosing, 'never' | 'custom'>, number> = {
  '1d': DAY,
  '3d': 3 * DAY,
  '1w': 7 * DAY
};

/**
 * Unicode White_Space, which the server's trim (Rust's) takes from both ends: next line (U+0085)
 * included, and the byte order mark left, unlike JavaScript's `trim()`.
 */
const WHITE_SPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;

/**
 * What has no place in an option, which is one line of plain text (the server's
 * `is_out_of_place`): control characters, line and paragraph separators, and the bidirectional
 * overrides and isolates that can make text read differently from what it says.
 */
const OUT_OF_PLACE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

function trimmed(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && WHITE_SPACE.test(text.charAt(start))) start++;
  while (end > start && WHITE_SPACE.test(text.charAt(end - 1))) end--;
  return text.slice(start, end);
}

/** How the server tells options apart: after NFC and lowercasing. */
function comparable(text: string): string {
  return trimmed(text).normalize('NFC').toLowerCase();
}

let lastKey = 0;
const nextKey = () => `option-${++lastKey}`;

/** A new poll: two empty options, single choice, open until someone closes it. */
export function newPollDraft(): PollDraft {
  return {
    options: [
      {key: nextKey(), text: ''},
      {key: nextKey(), text: ''}
    ],
    multipleChoice: false,
    closing: 'never',
    closesAt: null
  };
}

/** Another empty option, up to the limit of ten. */
export function addOption(draft: PollDraft): PollDraft {
  if (draft.options.length >= POLL_LIMITS.maxOptions) return draft;
  return {...draft, options: [...draft.options, {key: nextKey(), text: ''}]};
}

/** Removes an option, keeping at least two. */
export function removeOption(draft: PollDraft, key: string): PollDraft {
  if (draft.options.length <= POLL_LIMITS.minOptions) return draft;
  return {...draft, options: draft.options.filter(option => option.key !== key)};
}

function closingProblem(draft: PollDraft, now: number): string | null {
  if (draft.closing !== 'custom') return null;
  if (draft.closesAt === null) return 'Choose when the poll closes.';
  const at = Date.parse(draft.closesAt);
  if (Number.isNaN(at)) return 'Choose when the poll closes.';
  if (at < now + POLL_LIMITS.minDurationMinutes * MINUTE) {
    return `Choose a time at least ${POLL_LIMITS.minDurationMinutes} minutes from now.`;
  }
  if (at > now + POLL_LIMITS.maxDurationDays * DAY) {
    return `Choose a time within ${POLL_LIMITS.maxDurationDays} days.`;
  }
  return null;
}

/** What's wrong with the poll, option by option and with its closing time, or null. */
export function pollDraftErrors(draft: PollDraft, now = Date.now()): PollDraftErrors | null {
  const firstSeen = new Map<string, number>();
  const options = draft.options.map((option, index) => {
    const text = trimmed(option.text);
    if (text === '') {
      return index < POLL_LIMITS.minOptions ? 'Write an option.' : 'Write an option, or remove it.';
    }
    if (OUT_OF_PLACE.test(text)) return 'Keep each option on one line, without control characters.';
    if (!hasVisibleCharacter(text)) return 'Write something for each option.';
    const length = [...text].length;
    if (length > POLL_LIMITS.optionMaxLength) {
      return `Options can be up to ${POLL_LIMITS.optionMaxLength} characters; this one has ${length}.`;
    }
    const same = firstSeen.get(comparable(text));
    if (same !== undefined) return `This is the same as option ${same + 1}.`;
    firstSeen.set(comparable(text), index);
    return null;
  });
  const closesAt = closingProblem(draft, now);
  return options.some(Boolean) || closesAt ? {options, closesAt} : null;
}

/**
 * A poll as a post that isn't published yet keeps it (see lib/unsent.ts): with its closing as
 * chosen, so a preset counts from each time it's sent, and a chosen date and time stays as it is.
 */
export interface UnsentPoll {
  /** Trimmed, in order. */
  options: string[];
  multipleChoice: boolean;
  closing: PollClosing;
  /** For `custom`: the chosen time (RFC 3339); null otherwise. */
  closesAt: string | null;
}

/** The poll being written, to keep with the post until it's published. */
export function toUnsentPoll(draft: PollDraft): UnsentPoll {
  return {
    options: draft.options.map(option => trimmed(option.text)),
    multipleChoice: draft.multipleChoice,
    closing: draft.closing,
    closesAt: draft.closing === 'custom' ? draft.closesAt : null
  };
}

/** The `poll` a new post sends, with a preset closing time counted from `now`. */
export function pollInputAt(poll: UnsentPoll, now = Date.now()): PollInput {
  let closesAt: string | null = null;
  if (poll.closing === 'custom') closesAt = poll.closesAt;
  else if (poll.closing !== 'never') closesAt = new Date(now + PRESETS[poll.closing]).toISOString();
  return {options: poll.options, multipleChoice: poll.multipleChoice, closesAt};
}

/** The `poll` of a new post, with preset closing times counted from `now`. */
export function toPollInput(draft: PollDraft, now = Date.now()): PollInput {
  return pollInputAt(toUnsentPoll(draft), now);
}

/** A kept poll back in the composer, to change before sending again. */
export function draftFromUnsentPoll(poll: UnsentPoll): PollDraft {
  return {
    options: poll.options.map(text => ({key: nextKey(), text})),
    multipleChoice: poll.multipleChoice,
    closing: poll.closing,
    closesAt: poll.closing === 'custom' ? poll.closesAt : null
  };
}

const CLOSINGS: ReadonlySet<unknown> = new Set<PollClosing>(['never', '1d', '3d', '1w', 'custom']);

/** Whether `value`, read back from storage, is a poll as an unsent post keeps it. */
export function isUnsentPoll(value: unknown): value is UnsentPoll {
  if (typeof value !== 'object' || value === null) return false;
  const poll = value as Record<string, unknown>;
  return (
    Array.isArray(poll.options) &&
    poll.options.every(option => typeof option === 'string') &&
    typeof poll.multipleChoice === 'boolean' &&
    CLOSINGS.has(poll.closing) &&
    (poll.closesAt === null || typeof poll.closesAt === 'string')
  );
}

/** Whether two kept polls would send the same poll. */
export function isSameUnsentPoll(a: UnsentPoll | null, b: UnsentPoll | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.multipleChoice === b.multipleChoice &&
    a.closing === b.closing &&
    a.closesAt === b.closesAt &&
    a.options.length === b.options.length &&
    a.options.every((option, index) => option === b.options[index])
  );
}
