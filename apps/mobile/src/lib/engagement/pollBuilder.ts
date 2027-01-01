// The composer's poll builder without React: 2–10 options, "Allow multiple answers", and when the
// poll closes (never, after 1 day, 3 days or a week, or at a chosen date and time). It mirrors the
// server's rules (the plan's Polls): each option 1–100 characters after trimming, on one line, and no
// two the same after NFC and lowercasing; a closing time 5 minutes to 90 days ahead. The server checks
// again and has the final say. Copy is British English. Pure, so it can be unit-tested in Node.

import { POLL_LIMITS, type PollInput } from '@beacon/core';
import { DAY_MS, MINUTE_MS, formatDateTime } from '../time';

export type PollClosing = { readonly kind: 'never' } | { readonly kind: 'after'; readonly days: 1 | 3 | 7 } | { readonly kind: 'at'; readonly time: number };

export interface PollDraft {
  readonly options: readonly string[];
  readonly multipleChoice: boolean;
  readonly closing: PollClosing;
}

export type PollDraftAction =
  | { readonly type: 'set-option'; readonly index: number; readonly text: string }
  | { readonly type: 'add-option' }
  | { readonly type: 'remove-option'; readonly index: number }
  | { readonly type: 'set-multiple'; readonly multipleChoice: boolean }
  | { readonly type: 'set-closing'; readonly closing: PollClosing };

/** The preset closings, in the order the builder offers them; "a date and time" comes after. */
export const CLOSING_CHOICES: readonly PollClosing[] = [{ kind: 'never' }, { kind: 'after', days: 1 }, { kind: 'after', days: 3 }, { kind: 'after', days: 7 }];

export function newPollDraft(): PollDraft {
  return { options: ['', ''], multipleChoice: false, closing: { kind: 'never' } };
}

/** Control characters, line breaks included, which an option can't hold: they become spaces. */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

export function pollDraftReducer(draft: PollDraft, action: PollDraftAction): PollDraft {
  switch (action.type) {
    case 'set-option': {
      const text = action.text.replace(CONTROLS, ' ');
      return { ...draft, options: draft.options.map((option, index) => (index === action.index ? text : option)) };
    }
    case 'add-option':
      return draft.options.length >= POLL_LIMITS.maxOptions ? draft : { ...draft, options: [...draft.options, ''] };
    case 'remove-option':
      return draft.options.length <= POLL_LIMITS.minOptions ? draft : { ...draft, options: draft.options.filter((_, index) => index !== action.index) };
    case 'set-multiple':
      return { ...draft, multipleChoice: action.multipleChoice };
    case 'set-closing':
      return { ...draft, closing: action.closing };
  }
}

/** Anything typed in the builder, worth asking about before it's discarded. */
export function pollDraftHasContent(draft: PollDraft): boolean {
  return draft.options.some((option) => option.trim() !== '');
}

export interface PollCheck {
  /** The poll can be sent. */
  readonly valid: boolean;
  /** What's wrong with each option, in the same order; null when nothing is. */
  readonly optionProblems: readonly (string | null)[];
  readonly closingProblem: string | null;
  /** Why the poll can't be sent yet when no option or closing is at fault. */
  readonly hint: string | null;
}

/** Options compare after trimming, NFC and lowercasing, as the server compares them. */
function comparable(option: string): string {
  const trimmed = option.trim();
  let normalised = trimmed;
  try {
    normalised = typeof trimmed.normalize === 'function' ? trimmed.normalize('NFC') : trimmed;
  } catch {
    // Some Hermes builds can't normalise; the server's check is the one that counts.
  }
  return normalised.toLocaleLowerCase('en-GB');
}

const length = (text: string) => Array.from(text).length;

export function checkPoll(draft: PollDraft, now: number): PollCheck {
  const seen = new Map<string, number>();
  const optionProblems = draft.options.map((option, index) => {
    const trimmed = option.trim();
    if (trimmed === '') return null;
    if (length(trimmed) > POLL_LIMITS.optionMaxLength) return `Options can be up to ${POLL_LIMITS.optionMaxLength} characters.`;
    const key = comparable(option);
    const first = seen.get(key);
    if (first !== undefined) return `This is the same as option ${first + 1}.`;
    seen.set(key, index);
    return null;
  });
  let closingProblem: string | null = null;
  if (draft.closing.kind === 'at') {
    const ahead = draft.closing.time - now;
    if (ahead < POLL_LIMITS.minDurationMinutes * MINUTE_MS) closingProblem = `Choose a time at least ${POLL_LIMITS.minDurationMinutes} minutes from now.`;
    else if (ahead > POLL_LIMITS.maxDurationDays * DAY_MS) closingProblem = `Polls can stay open for up to ${POLL_LIMITS.maxDurationDays} days.`;
  }
  const empty = draft.options.some((option) => option.trim() === '');
  const count = draft.options.length;
  const countOk = count >= POLL_LIMITS.minOptions && count <= POLL_LIMITS.maxOptions;
  const hint = empty ? 'Give every option some text, or remove the empty ones.' : null;
  const valid = !empty && countOk && closingProblem === null && optionProblems.every((problem) => problem === null);
  return { valid, optionProblems, closingProblem, hint };
}

/** The poll as `CreatePostRequest` sends it; a preset closing is worked out from the time of sending. */
export function pollInput(draft: PollDraft, now: number): PollInput {
  const closesAt =
    draft.closing.kind === 'never' ? null : new Date(draft.closing.kind === 'after' ? now + draft.closing.days * DAY_MS : draft.closing.time).toISOString();
  return { options: draft.options.map((option) => option.trim()), multipleChoice: draft.multipleChoice, closesAt };
}

/** "Never", "In 3 days", "On 3 Jan 2027 at 14:05". */
export function closingLabel(closing: PollClosing): string {
  switch (closing.kind) {
    case 'never':
      return 'Never';
    case 'after':
      return closing.days === 7 ? 'In 1 week' : closing.days === 1 ? 'In 1 day' : `In ${closing.days} days`;
    case 'at':
      return `On ${formatDateTime(closing.time)}`;
  }
}

/** Where the date and time picker starts: this time tomorrow, at the next full hour. */
export function defaultCustomClosing(now: number): number {
  const date = new Date(now + DAY_MS);
  if (date.getMinutes() > 0 || date.getSeconds() > 0 || date.getMilliseconds() > 0) date.setHours(date.getHours() + 1, 0, 0, 0);
  return date.getTime();
}

/** A poll as it was sent: what the builder held, and the request it made. */
export interface SentPoll {
  readonly draft: PollDraft;
  readonly input: PollInput;
}

/**
 * The poll to send. While the builder is as it was for an earlier try, that try's poll goes again,
 * closing time included, so a retry is the same post and can reuse its Idempotency-Key.
 */
export function pollToSend(draft: PollDraft, earlier: SentPoll | null, now: number): SentPoll {
  if (earlier !== null && JSON.stringify(earlier.draft) === JSON.stringify(draft)) return earlier;
  return { draft, input: pollInput(draft, now) };
}
