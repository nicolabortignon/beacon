// Parsing the engagement a post carries (v0.0.4): its reactions and its poll. Strict, in the style of
// groupsApi.ts: a part that is there must be well-formed, or it reads as malformed (undefined). Flags
// follow the usual rule: only `true` counts, so the app never offers more than the server allows.

import type { components } from '@beacon/api';
import { REACTION_TYPES } from '@beacon/core';
import { isRecord } from './api';
import { nullableText, parseEvery, wholeNumber } from './parsing';

type Schemas = components['schemas'];
type ReactionType = Schemas['ReactionType'];

const KNOWN_REACTIONS: readonly string[] = REACTION_TYPES;

/** One of Beacon's seven reactions; anything else, such as a reaction from a newer server, is undefined. */
export function parseReactionType(value: unknown): ReactionType | undefined {
  return typeof value === 'string' && KNOWN_REACTIONS.includes(value) ? (value as ReactionType) : undefined;
}

/** No reactions: all seven counts zero. What a post from a server older than 0.0.4 has. */
export function noReactions(): Schemas['ReactionSummary'] {
  const counts = Object.fromEntries(REACTION_TYPES.map((type) => [type, 0])) as Record<ReactionType, number>;
  return { counts, total: 0, viewerReaction: null };
}

/**
 * Reactions on a post or comment: all seven counts and the total as whole numbers, and the person's
 * own reaction or null. A reaction of theirs from a newer server reads as none, so the app only ever
 * shows one of the seven as chosen.
 */
export function parseReactionSummary(data: unknown): Schemas['ReactionSummary'] | undefined {
  if (!isRecord(data) || !isRecord(data.counts)) return undefined;
  const { counts } = noReactions();
  for (const type of REACTION_TYPES) {
    const count = wholeNumber(data.counts[type]);
    if (count === undefined) return undefined;
    counts[type] = count;
  }
  const total = wholeNumber(data.total);
  if (total === undefined || (data.viewerReaction !== null && typeof data.viewerReaction !== 'string')) return undefined;
  return { counts, total, viewerReaction: parseReactionType(data.viewerReaction) ?? null };
}

export function parsePollOption(data: unknown): Schemas['PollOption'] | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.text !== 'string') return undefined;
  const voteCount = wholeNumber(data.voteCount);
  return voteCount === undefined ? undefined : { id: data.id, text: data.text, voteCount };
}

/** Only flags that are exactly `true` count. */
export function parsePollViewer(data: unknown): Schemas['PollViewer'] {
  const flags = isRecord(data) ? data : {};
  return { canVote: flags.canVote === true, canClose: flags.canClose === true };
}

/** A poll: every option well-formed, the person's votes naming its options, and its times as text or null. */
export function parsePoll(data: unknown): Schemas['Poll'] | undefined {
  if (!isRecord(data)) return undefined;
  const options = parseEvery(data.options, parsePollOption);
  if (options === undefined) return undefined;
  const optionIds = new Set(options.map((option) => option.id));
  const viewerVotes = parseEvery(data.viewerVotes, (id) => (typeof id === 'string' && optionIds.has(id) ? id : undefined));
  const closesAt = nullableText(data.closesAt);
  const closedAt = nullableText(data.closedAt);
  const voterCount = wholeNumber(data.voterCount);
  if (viewerVotes === undefined || closesAt === undefined || closedAt === undefined || voterCount === undefined) return undefined;
  return {
    options,
    // Anything but `true` reads as single choice, the narrower way to vote.
    multipleChoice: data.multipleChoice === true,
    closesAt,
    closedAt,
    voterCount,
    viewerVotes,
    viewer: parsePollViewer(data.viewer),
  };
}
