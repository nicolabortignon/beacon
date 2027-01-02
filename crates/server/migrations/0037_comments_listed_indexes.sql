-- Hadar's load test (see docs/ops/load-test.md): an index for the comments lists and counts show.
--
-- Since moderators' removals leave tombstones (0017), the comments a post lists and counts are
-- those not deleted or removed by a moderator (`policy::sql_comment_listed!`): `deleted_at is
-- null or removed_by_moderator`. The partial indexes of 0005 only cover `deleted_at is null`, so
-- none of them could serve those queries: a page of comments walked the whole table for its
-- rows and once more for each comment's reply count, and a post's comment count walked it too.
-- This one matches the predicate, so lists and counts read only the post's own comments. Reply
-- counts go through 0034's `comments_parent_id_idx`, which covers every reply.
create index comments_listed_post_idx on comments (post_id, id)
    where parent_id is null and (deleted_at is null or removed_by_moderator);
