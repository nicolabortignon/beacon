# Capella: search

> **For Claude:** one track (`feature/capella-search`, from `develop`), test-first (superpowers:test-driven-development): server first, then web and mobile against the contract. Ships as its own release once reviewed.

**Goal:** anyone signed in can search Beacon for people, groups, posts and comments, from a search page on web and a search screen on mobile, and get only what they're allowed to see. Typing in a search field suggests people and groups as you go (F22 in `docs/research/workplace-features.md`; chats follow with Arcturus).

**Architecture:** design doc §3 ("Search": Postgres full-text search with weighted `tsvector`s and `websearch_to_tsquery`, pg_trgm for names, visibility filtered in SQL). No search engine, no new dependency. People search reuses the directory's trigram search (v0.0.2). Visibility reuses the v0.0.3 rules and their SQL predicates in `policy`.

**Not in scope:** chats (Arcturus), files and attachment names, poll options, accent-insensitive matching (`unaccent`), saved searches and filters by author, group or date, and wiring the header's search field, which is Aston's (see "Handover").

---

## Contracts

### What's searchable, and who sees it

| Kind | Matched on | Shown to the viewer when |
|---|---|---|
| People | name, email, job title, department: substring and trigram (typo-tolerant), as the directory | the person is active. Deactivated people are left out |
| Groups | name (substring and trigram), name and description (full text) | the group is open or closed, or the viewer is a member (`policy::see_group`). Secret groups only for members; organisation owners and admins get no exception. Archived groups are included |
| Posts | the reader's text of the body (full text), and its hashtags | the post isn't deleted and the viewer may read the group's posts now (`policy::read_posts`): any open group, and closed and secret groups they're a member of. Leaving a group takes its closed or secret posts out of their results at once |
| Comments and replies | the reader's text of the body (full text) | the comment isn't deleted, nor its post, nor (for a reply) its top-level comment, and the viewer may read the post (`policy::read_engagement`) |

- **The reader's text** of a post or comment is what `beacon_content::extract` calls `plain_text`: mentions as `@Name`, hashtags as `#text`, links as their text, no Markdown, never HTML. The server writes it with every body, into `plain_text`, and Postgres derives the search vector from it. Control characters other than tab and newline are replaced by spaces.
- **Visibility is checked in SQL** with `policy::sql_can_read_posts!` and the new `policy::sql_can_see_group!`, each tested to agree with its rule for every kind of group, group role and organisation role. Results are loaded again, with the same checks, before they're returned.
- **Deactivated authors'** posts and comments stay searchable, as they stay in feeds.

### Queries
- **`q`:** trimmed, control characters replaced by spaces; 1–200 characters (`validation_failed` on `q` otherwise: "Type something to search for.", "Use at most 200 characters."). Both apps say "Use at most 200 characters." at the search field instead of sending a longer query (`searchQueryProblem` in `packages/core`): shown under it, announced, and read as part of the field.
- **Full text:** `websearch_to_tsquery('english', q)`: words (stemmed, so "launches" finds "launch"), `"quoted phrases"`, `or`, and `-word` to leave a word out. Common words ("the", "and") are ignored; a query of only those finds no posts or comments, but can still find people and groups by name.
- **Names:** people and groups are found by name (substring and trigram) on the words `q` asks for, never on a `-word` or `-"phrase"` it leaves out, nor on `or`: "launch -marketing" doesn't list the Marketing group. A query that asks for no words ("-marketing", "or") finds no people or groups. Typeahead matches what's typed.
- **Hashtags:** words of `q` that start with `#` and are hashtags (the v0.0.3 rules, normalised) are filters. With any: only posts are searched, each must carry every one of the hashtags (`post_hashtags`), the rest of `q`, if any, must match as full text, and results are newest first. At most 5 hashtags (`validation_failed` on `q`: "Search for at most 5 hashtags at once."). Comments don't carry hashtags (v0.0.4), so they aren't in hashtag results.
- **Order:**
  - people: the directory's relevance (trigram word similarity), then name;
  - groups: name similarity × 2 + the full-text rank of name and description, then name;
  - posts and comments: full-text rank × a recency weight of `1 / (1 + age / 60 days)`, then newest first. The age is measured from the time of the first page, which the cursor carries, so pages never shift;
  - hashtag searches: newest first.

### API (`/api/v1`, in the OpenAPI contract)

| Method and path | Request | Response |
|---|---|---|
| `GET /search` | `?q=&type=&cursor=&limit=`. `type`: `all` (default), `people`, `groups`, `posts`, `comments`. `limit` 1–50, default 20 | `200 SearchResults` |
| `GET /search/typeahead` | `?q=&limit=`. `limit` 1–10, default 5 | `200 TypeaheadResults`: people whose names have a word starting with `q` (names starting with it first, then by name), and groups by name (substring and trigram). Empty lists for an empty `q` or one starting with `#` |

- **`type=all`:** `items` holds posts and comments together, in one order. The first page (no `cursor`) also carries `topPeople` and `topGroups`, the best 3 of each, with `morePeople` and `moreGroups` saying whether `type=people` or `type=groups` would find more.
- **Other types:** `items` holds only that kind; `topPeople` and `topGroups` are empty.
- **Errors:** `401 unauthorized`; `422 validation_failed` on `q`, `type`, `limit` or `cursor` (a cursor from another type or query shape); `429 rate_limited` with `Retry-After`; `503 busy` if a search runs past its 5-second statement timeout.
- **Rate limits,** per person, in memory like the others: searches 60 a minute, typeahead 300 a minute.

### Types (`packages/core/src/search.ts`, checked against the contract by `search.contract.ts`)

```ts
export type SearchType = 'all' | 'people' | 'groups' | 'posts' | 'comments';
export const SEARCH_TYPES: readonly SearchType[];

/** A range of `text`, in UTF-16 code units (JavaScript string indices), end exclusive. */
export interface TextRange { start: number; end: number }
/** Plain text and the parts to highlight: sorted, not overlapping, never inside a surrogate pair. */
export interface HighlightedText { text: string; highlights: TextRange[] }

export interface PersonResult { type: 'person'; person: UserSummary; name: HighlightedText }
export interface GroupResult {
  type: 'group'; group: GroupSummary; name: HighlightedText;
  description: HighlightedText | null; // null when the group has none
}
export interface SearchPost {
  id: string; group: GroupRef; author: UserSummary; createdAt: string; editedAt: string | null;
}
export interface PostResult { type: 'post'; post: SearchPost; snippet: HighlightedText }
export interface SearchComment {
  id: string; postId: string; parentId: string | null; group: GroupRef; author: UserSummary;
  createdAt: string; editedAt: string | null;
}
export interface CommentResult { type: 'comment'; comment: SearchComment; snippet: HighlightedText }
export type SearchResult = PersonResult | GroupResult | PostResult | CommentResult;

export interface SearchResults {
  items: SearchResult[];
  nextCursor: string | null;
  topPeople: PersonResult[];  // type=all, first page only
  topGroups: GroupResult[];
  morePeople: boolean;
  moreGroups: boolean;
  hashtags: string[];         // the hashtags q filtered by, normalised
}
export interface TypeaheadResults { people: PersonResult[]; groups: GroupResult[] }

export const SEARCH_LIMITS = {
  maxQueryLength: 200, maxHashtags: 5, defaultLimit: 20, maxLimit: 50,
  typeaheadDefault: 5, typeaheadMax: 10, topResults: 3, snippetLength: 240,
} as const;
```

### Snippets and highlights
- **The server never returns HTML.** Snippets are plain text with highlight ranges; clients render the ranges as text spans (`<mark>` on web, styled `Text` on mobile), never as markup.
- **Posts, comments and group descriptions:** Postgres marks the matched words (`ts_headline` over the reader's text, with every match marked, using two control characters as markers, which the stored text can't hold). The server takes a window of at most 240 characters around the first match, cut at spaces, plus an ellipsis (`…`) at each cut end, so a snippet is at most 242 characters; it collapses runs of whitespace to one space. Hashtag searches mark each `#tag` they searched for.
- **Names:** every occurrence of each word of `q` in the name, ignoring case.
- **Offsets** are UTF-16 code units of `text`, so `text.slice(start, end)` is the highlighted part in both apps. Tests cover emoji, combining marks, right-to-left text and characters whose lowercase is longer.

### Migration `0011_search.sql` (the coordinator may renumber it)
- `posts.plain_text text` and `comments.plain_text text`: the reader's text, written with every body. `null` only for rows written before 0011 until they're indexed.
- `posts.search_vector` and `comments.search_vector`: `tsvector generated always as (to_tsvector('english', coalesce(plain_text, ''))) stored`, each with a GIN index `where deleted_at is null`, and a partial index on `id` `where plain_text is null` for the backfill.
- `groups.search_vector`: `generated always as (setweight(to_tsvector('english', name), 'A') || setweight(to_tsvector('english', description), 'B')) stored`, with a GIN index. Names keep their trigram index (v0.0.3).
- People keep `users.search_text` and its trigram index (v0.0.2).
- **Kept up to date:** the search vectors are generated columns, so every insert and update of the text updates them in the same statement. Posts, comments and sample data write `plain_text` with the body. Deleting is a soft delete, filtered by the queries and the partial indexes.
- **Backfill:** the hourly clean-up (v0.0.4), which first runs at start, indexes posts and comments whose `plain_text` is `null`, 500 at a time, parsing on a blocking thread, updating only rows whose body hasn't changed meanwhile. So it finishes after an interrupted start, and catches anything written without its reader's text within the hour; with nothing to do it costs one index lookup per table.

### Performance
- **Target:** under about 100 ms per search in the server, at 3,000 people and tens of thousands of posts and comments, on the Mac; typeahead well under that.
- **Measured** with `search_timings` (ignored by default: `cargo test --release -p beacon-server --test search -- --ignored --nocapture search_timings`): 3,000 sample people, their posts and comments copied further back in time to 30,000 posts and about 79,000 comments, searched by someone in every group (the largest sets to filter). Medians of five runs over HTTP, release build, on the Mac (2027-01-01, with other agents building alongside):

  | Search | Median |
  |---|---|
  | `type=all`, the most common word in posts (6,800 posts match) | 34 ms |
  | `type=posts`, two common words (3,360 match) | 17 ms |
  | `type=comments`, a common word | 14 ms |
  | `type=all`, a rare word | 35 ms |
  | `type=posts`, the most used hashtag | 8 ms |
  | `type=people`, a name (94 match) | 11 ms |
  | `type=people`, `sam` (in every sample address, `@sample.invalid`, so all 3,000 match) | 31 ms |
  | `type=groups` | 18 ms |
  | typeahead, 1 to 4 letters | 13–16 ms |

  The full-text query itself takes 8 ms for the most common word (`EXPLAIN ANALYZE`: a bitmap scan of `posts_search_idx`, then a top-N sort of the 6,800 ranks). The rest is the page's snippets, people and groups, and round trips.
- **Fixed on the way:** Postgres costs pg_trgm's word-similarity operator as if it were free, so the directory's people search read every row and computed each similarity: 19 ms at 3,000 people whatever the query. The people search now runs with sequential scans off, so it uses the trigram index: 1.5 ms for a name (the directory benefits too). A query that matches everyone (part of the shared email domain) still scores every row, about 21 ms. Typeahead matches names by word prefix instead, which stays cheap even for one or two letters.

---

## Tests
- **Rust** (`#[sqlx::test]` over HTTP):
  - **Permissions, for each kind:** open, closed and secret groups as members and non-members (organisation owners and admins included); leaving a group; deleted posts, deleted comments, replies under a deleted comment, comments on a deleted post; deactivated people left out; secret groups' names and descriptions hidden; the same for typeahead.
  - **SQL agreement:** `sql_can_see_group!` agrees with `policy::see_group` for every kind of group, group role and organisation role.
  - **Matching:** stemming, phrases, exclusions, stop words only; `-word`s and `or` never match names; `#tag` and `#tag` with words; too many hashtags; edits re-index; archived groups (open ones found, secret ones hidden from outsiders); sample data and pre-0011 rows (backfill, from the clean-up) are found.
  - **The reader's text** is stored by every writer: creating and editing posts (polls included), comments and replies, and sample data.
  - **Snippets:** plain text, never Markdown or HTML; windows and ellipses; whitespace collapsed; UTF-16 offsets with emoji, combining marks, right-to-left text and longer lowercase; names highlighted.
  - **Pagination and limits:** cursors walk every result once; cursors of another type refused; `q`, `type` and `limit` validated; rate limits; `type=all`'s top people and groups.
  - **Unit:** the snippet window, offset conversion and hashtag scanning.
- **Vitest (web):** the page's states (no query, loading, results, no results, error with retry), tabs, highlighted snippets rendered as text (Markdown and HTML shown literally), result links (people, groups, posts, comments to their post), "Show more", the polite result count, and the address keeping `q` and `type`.
- **Mobile:** the search screen's flow (query, tabs, results, empty, error, load more) and the header button on Home.

## Follow-ups
- **A time limit per search, and a cap on searches at once.** The 5 seconds are Postgres's `statement_timeout`, so they limit each statement, not the search: a first page of `all` runs several (the full-text page, loading its posts and comments, people, groups and their descriptions), and could take longer than 5 seconds in all. Nor is the number of searches running at once capped, beyond each person's 60 a minute, so many people searching together could take most of the pool's connections. Later: run each search and typeahead under a `tokio::time::timeout` for the whole request, and take a permit from a small semaphore (a few searches at once per server) first, answering `503 busy` with `Retry-After` when none is free or the time runs out.

## Handover (Aston's lane)
The header's "Search Beacon" field in `apps/web/src/app/AppShell.tsx` should navigate to `/search?q=<text>` on submit. The `/search` page works on its own without it.
