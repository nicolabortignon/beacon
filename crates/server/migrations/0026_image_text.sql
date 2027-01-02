-- Images in posts (Mirfak): a post's body can place its own image attachments between its
-- paragraphs, `![alt text](attachment:<id>)` on a line of its own, and what its images say is
-- searchable with what its text says.
--
-- image_text holds what a post's images say: the descriptions of the images its body places, in
-- body order, then its attachments' descriptions (post_attachments.alt_text), in display order,
-- each distinct one once, empty ones left out, one per line. Only the server parses Beacon
-- Markdown, so it writes image_text with every body or attachment change, in the same transaction,
-- as it writes plain_text (0011). The search vector now covers both; snippets stay plain_text, so a
-- match only in image_text finds the post with the start of its text as the snippet.
--
-- Attachments' descriptions weren't indexed before, so existing posts get theirs here. No post
-- placed images before this migration. The search vector is dropped before the backfill and added
-- again after it, so posts is rewritten once.

alter table posts add column image_text text not null default '';

drop index posts_search_idx;
alter table posts drop column search_vector;

update posts p set image_text = d.texts
from (
    select post_id, string_agg(alt_text, E'\n' order by first_position) as texts
    from (
        select post_id, alt_text, min(position) as first_position
        from post_attachments
        where alt_text <> ''
        group by post_id, alt_text
    ) described
    group by post_id
) d
where p.id = d.post_id;

alter table posts add column search_vector tsvector
    generated always as (
        to_tsvector('english', coalesce(plain_text, '') || E'\n' || image_text)
    ) stored;
create index posts_search_idx on posts using gin (search_vector) where deleted_at is null;
