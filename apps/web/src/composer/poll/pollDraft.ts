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

/** The `poll` of a new post, with preset closing times counted from `now`. */
export function toPollInput(draft: PollDraft, now = Date.now()): PollInput {
  let closesAt: string | null = null;
  if (draft.closing === 'custom') closesAt = draft.closesAt;
  else if (draft.closing !== 'never') closesAt = new Date(now + PRESETS[draft.closing]).toISOString();
  return {
    options: draft.options.map(option => trimmed(option.text)),
    multipleChoice: draft.multipleChoice,
    closesAt
  };
}
