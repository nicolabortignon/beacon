/**
 * Compile-time check that the shared search types (./search.ts) are exactly the server's OpenAPI
 * contract, as generated into @beacon/api. The web and mobile apps compile against the shared
 * types, so `npm run typecheck` fails here when the contract and the apps drift apart. Nothing in
 * this file exists at runtime.
 */

import type { components } from '@beacon/api';
import type * as Search from './search';

type Schemas = components['schemas'];

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type: no field missing, extra, optional or wider. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

export type SearchMatchesTheContract = [
  Expect<Same<Search.SearchType, Schemas['SearchType']>>,
  Expect<Same<Search.TextRange, Schemas['TextRange']>>,
  Expect<Same<Search.HighlightedText, Schemas['HighlightedText']>>,
  Expect<Same<Search.PersonResult, Schemas['PersonResult']>>,
  Expect<Same<Search.GroupResult, Schemas['GroupResult']>>,
  Expect<Same<Search.SearchPost, Schemas['SearchPost']>>,
  Expect<Same<Search.PostResult, Schemas['PostResult']>>,
  Expect<Same<Search.SearchComment, Schemas['SearchComment']>>,
  Expect<Same<Search.CommentResult, Schemas['CommentResult']>>,
  Expect<Same<Search.SearchResult, Schemas['SearchResult']>>,
  Expect<Same<Search.SearchResults, Schemas['SearchResults']>>,
  Expect<Same<Search.TypeaheadResults, Schemas['TypeaheadResults']>>,
];
