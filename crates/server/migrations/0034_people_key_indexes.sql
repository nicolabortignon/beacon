-- What Postgres checks when sample data is removed, which deletes its people and their comments:
-- for each row deleted and each foreign key pointing at its table, Postgres looks for rows still
-- pointing at it. Without an index on the key's column (a partial one counts only if it keeps
-- every row with a value) each look reads the whole table, dead rows included, since removal
-- deletes sample posts, comments and photos earlier in the same transaction. For 3,000 sample
-- people that was 3,000 reads each of `media`, `comments` and, twice, `posts`, and a read of
-- `comments` for each of some 8,000 comments going (about 0.85 s of a 3 to 5 s removal). As
-- `chat_messages_deleted_by_idx` (0017) does for chat messages. The sample_data test
-- `deleting_people_finds_what_points_at_them_through_indexes` names the keys left without one.
--
-- Plain `create index`, not `concurrently` (which can't run in a migration's transaction): the
-- server applies migrations before it takes requests, so nothing is waiting to write; media has
-- a row per upload, and the others hold only the rows with a value (deleted or pinned posts,
-- deleted comments, replies).

-- Who uploaded each file: also sample-data removal's lookup of sample people's photos.
create index media_owner_idx on media (owner_id) where owner_id is not null;

create index posts_deleted_by_idx on posts (deleted_by) where deleted_by is not null;
create index posts_pinned_by_idx on posts (pinned_by) where pinned_by is not null;
create index comments_deleted_by_idx on comments (deleted_by) where deleted_by is not null;
-- The replies' key to their parent: `comments_parent_idx` leaves deleted comments out, so the
-- check can't use it.
create index comments_parent_id_idx on comments (parent_id) where parent_id is not null;
