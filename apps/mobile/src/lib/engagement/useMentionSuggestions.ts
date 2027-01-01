// People to mention for the `@` word at the caret, as in the post composer: found with activeTokenAt
// (through the composer's activeToken), after a short pause in typing, and only people whose ID can
// be written as a mention (serializeMention needs a UUID).

import type { ActiveToken, UserSummary } from '@beacon/core';
import { useEffect, useState } from 'react';
import { listUsers } from '../accountsApi';
import type { ApiClient } from '../api';
import { activeToken, canMention, type Segment, type Selection } from '../composer/segments';

/** Suggestions wait for a short pause in typing. */
const SUGGESTION_DELAY_MS = 200;
const MAX_SUGGESTIONS = 4;

export interface MentionSuggestions {
  /** The `@` word at the caret, when there is one with something typed after the `@`. */
  readonly token: ActiveToken | null;
  readonly people: readonly UserSummary[];
}

export function useMentionSuggestions(api: ApiClient, segments: readonly Segment[], selection: Selection): MentionSuggestions {
  const found = activeToken(segments, selection);
  const token = found !== null && found.kind === 'mention' && found.query !== '' ? found : null;
  const query = token?.query ?? '';
  const key = token === null ? null : `${token.start}:${token.query}`;
  const [people, setPeople] = useState<{ readonly key: string; readonly items: readonly UserSummary[] } | null>(null);
  useEffect(() => {
    if (key === null) {
      setPeople(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const result = await listUsers(api, { q: query, limit: MAX_SUGGESTIONS }, controller.signal);
      if (result.ok) setPeople({ key, items: result.data.items.filter(canMention).slice(0, MAX_SUGGESTIONS) });
    }, SUGGESTION_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, key, query]);
  return { token, people: people !== null && people.key === key ? people.items : [] };
}
