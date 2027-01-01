-- Sample data: a made-up organisation an owner can add to try Beacon out, and remove again
-- exactly (see docs/plans/2027-01-01-sample-data.md). Sample people and groups are marked, so
-- removal finds everything sample and nothing real. Sample people have no identity, password or
-- session, so nobody can sign in as them.

alter table users add column is_sample boolean not null default false;
alter table groups add column is_sample boolean not null default false;

create index users_sample_idx on users (id) where is_sample;
create index groups_sample_idx on groups (id) where is_sample;

-- Removing sample data deletes sample people last, and Postgres checks each deleted person
-- against every table that refers to people. Without an index, each check reads the whole table,
-- including the rows the removal has just deleted: with 3,000 people that's billions of rows.
-- These index the biggest such tables by person (also what a person's data export will need).
create index post_views_user_idx on post_views (user_id);
create index post_reactions_user_idx on post_reactions (user_id);
create index comment_reactions_user_idx on comment_reactions (user_id);
create index comments_author_idx on comments (author_id);

-- The current or last run of adding or removing sample data: one row at most, and none when
-- there's nothing to report. A run holds an advisory lock for as long as it works, so a row left
-- 'adding' or 'removing' with nobody holding the lock is a run the server never finished.
create table sample_data (
    id smallint primary key default 1 check (id = 1),
    state text not null check (state in ('adding', 'ready', 'removing', 'failed')),
    -- The size asked for, while adding, once ready, and when adding failed.
    people integer check (people in (50, 300, 3000)),
    -- While adding or removing: how far along, and (adding) what it's doing.
    progress smallint not null default 0 check (progress between 0 and 100),
    step text check (step in ('people', 'groups', 'posts', 'engagement', 'views', 'finishing')),
    -- Once ready: what was added.
    counts jsonb,
    -- When it failed: why, for people.
    message text,
    started_at timestamptz not null default now(),
    finished_at timestamptz,
    updated_at timestamptz not null default now()
);
