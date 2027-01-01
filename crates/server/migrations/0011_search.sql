-- Search (Capella): full-text search over posts, comments and groups. People keep the directory's
-- trigram search on users.search_text (0002), and group names their trigram index (0004).
--
-- Posts and comments are written in Beacon Markdown, which only the server parses, so the server
-- stores each one's reader's text (mentions as @Name, hashtags as #text, links as their text, no
-- Markdown) in plain_text with every body it writes. Postgres derives the search vectors from it
-- and from group names and descriptions as generated columns, so every insert and update keeps
-- them in step. Deletes are soft: the queries and the partial indexes leave deleted rows out.
--
-- plain_text is null only for rows written before this migration, until the server's backfill
-- (search::backfill, run after every start) has indexed them.

alter table posts add column plain_text text;
alter table posts add column search_vector tsvector
    generated always as (to_tsvector('english', coalesce(plain_text, ''))) stored;
create index posts_search_idx on posts using gin (search_vector) where deleted_at is null;
create index posts_unindexed_idx on posts (id) where plain_text is null;

alter table comments add column plain_text text;
alter table comments add column search_vector tsvector
    generated always as (to_tsvector('english', coalesce(plain_text, ''))) stored;
create index comments_search_idx on comments using gin (search_vector) where deleted_at is null;
create index comments_unindexed_idx on comments (id) where plain_text is null;

-- Names weigh more than descriptions.
alter table groups add column search_vector tsvector
    generated always as (
        setweight(to_tsvector('english', name), 'A')
            || setweight(to_tsvector('english', description), 'B')
    ) stored;
create index groups_search_idx on groups using gin (search_vector);
