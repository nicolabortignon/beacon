-- Hadar's load test (see docs/ops/load-test.md): indexes for the comments lists and counts show.
--
-- Since moderators' removals leave tombstones (0017), the comments a post lists and counts are
-- those not deleted or removed by a moderator (`policy::sql_comment_listed!`): `deleted_at is
-- null or removed_by_moderator`. The partial indexes of 0005 only cover `deleted_at is null`, so
-- none of them could serve those queries: a page of comments walked the whole table for its
-- rows and once more for each comment's reply count, and a post's comment count walked it too.
-- These match the predicate, so each reads only its post's comments, or its comment's replies.
create index comments_listed_post_idx on comments (post_id, id)
    where parent_id is null and (deleted_at is null or removed_by_moderator);
create index comments_listed_parent_idx on comments (parent_id, id)
    where deleted_at is null or removed_by_moderator;
