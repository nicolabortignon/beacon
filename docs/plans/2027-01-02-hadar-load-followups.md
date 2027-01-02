# Hadar: load-test follow-ups (server)

> **For Claude:** one track (`feature/hadar-load-followups`, from `origin/develop` with `feature/hadar-load-test` merged in), Martin's. Server only, no API shape change, no migration. Each item test-first and in its own commit. The findings are in `docs/ops/load-test.md` (B1, B4, B7) and the Bellatrix part 4 review.

**Goal:** the fixes the 3,000-person load test and the Bellatrix part 4 review asked for before 0.1.0.

## 1. Count updates, at most one per thing every 2 seconds (B1)

`seen.changed` and `reactions.changed` (posts and comments) were 84–99% of every realtime message. Martin's decision: coalesce them per post or comment over about 2 seconds, the latest counts winning; clients already replace counts with what each event carries.

**Where: before numbering, in the sequencer.** Once an event has a stream position, holding it back while later events go out would let a client's cursor pass it: a socket that reconnected then would resume after it and never hear it. So the sequencer holds these changes in the outbox instead, where nothing has a position yet:

- A count change whose post or comment had a count event numbered in the last 2 seconds stays in the outbox (`not exists` against the recent `realtime_events`, through `realtime_events_created_at_idx`). Everything else moves on as before, so a held change never holds up another.
- Once the window has passed, the next pass numbers one event for all the changes held for that thing (the last one's, with its time); the others are deleted. Its counts are read on delivery, after every change it stands for committed, so the latest counts win, and a replay reads them as they are then too.
- The first change after a quiet spell goes at once; a busy post sends its counts at most every 2 seconds (up to a second more, as the dispatcher looks every second when nothing wakes it).
- Numbering a count change later than a write that followed it is safe: each carries only a reference, counts are read on delivery, and it's dropped if its post or comment is gone by then.
- The window is `Limits::count_window` (2 s), read from the database's clock, so several replicas share it. Tests set it to zero (off) unless they're about it.

**Not `message.reactions.changed`.** The same shape, but not as safe: the reactor's other devices hear `message.own_reaction.changed` at once, so held counts would disagree with their own reaction for up to 2 seconds, and a conversation's audience is small, so there's little to save. `poll.changed` isn't asked for either.

Measured with `beacon-devtools load` on `beacon_load_martin`, before and after, in `docs/ops/load-test.md`.

## 2. Posting doesn't hold its group's row against comments (B4)

`POST /groups/{id}/posts` took the group's row `for no key update` at its start (`groups::lock_visible`), so comments and reactions in the group, which take it `for share`, queued behind the whole post. Updating `last_post_at` later alone changes nothing: the row is already held. So posting now:

- takes a transaction-level advisory lock for posting in that group, so posts in one group still happen one at a time (an `Idempotency-Key` replay still finds its original, and two posts can't both want the row at the end);
- holds the group's row `for share`, like comments: archiving, privacy, posting rules and members still can't change while it posts, and comments and reactions go ahead;
- updates `last_post_at` just before committing, the only moment it takes the row for itself, waiting only for comments and reactions already under way (none of them waits for anything the post holds).

Tests: a comment in the group answers while a post's transaction is held open mid-way (at its hashtag count); two posts at once both succeed.

## 3. A pool that's run dry answers `503` with `Retry-After`

A `PoolTimedOut` (directly or inside an error chain) answers `503 busy` with `Retry-After: 5`, the problem-details shape every `busy` uses, instead of `500`. Logged once per 10 seconds with how many were refused, not once per request.

## 4. Short directory searches read names, not trigrams (B7)

A people search (`GET /users?q=`, and people in `GET /search`) under four characters uses typeahead's match: names with a word starting with the letters, names starting with them first, then by name. Longer queries keep substring and trigram matching; queries with `@` keep exact email matching. A plan test at 3,000 people checks the short search never touches the trigram index.

## 5. Chat events about a message reach newcomers who can read it (Bellatrix part 4 review)

Events about a message (`message.updated`, `message.reactions.changed`, `message.deleted`) go to members whose history includes it (`policy::see_message`), whenever they joined: they only carry the message's current state, which those members can read anyway. So a moderator's removal or an author's delete that began before someone was added with shared history reaches them. Events without a message (`conversation.updated`) keep the `joined_at` check.

## 6. Moderator-removed chat attachments are purged

Removing a chat message as a moderator deletes its attachment rows, so the trigger from 0027 marks the media for the hourly clean-up, as an author's delete does. Nobody could fetch them any more anyway; the report's snapshot keeps what they were.
