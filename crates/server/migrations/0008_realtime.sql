-- Aldebaran: the realtime event stream (docs/plans/2027-01-01-aldebaran-realtime.md).
--
-- Each change writes a row to `realtime_outbox` in its own transaction, so a change that rolls
-- back never emits. The sequencer moves committed rows into `realtime_events`, numbering them
-- from `realtime_state.last_id`, which it holds locked until it commits: numbers become visible
-- strictly in order. Events name a group (about its content) or a person (about them); who
-- receives them is decided when they're delivered. No foreign keys: an event may outlive what
-- it's about (removing sample data deletes rows outright), and then it reaches nobody.

create table realtime_outbox (
    id bigint generated always as identity primary key,
    group_id uuid,
    user_id uuid,
    kind text not null,
    -- References only ({postId, authorId}, {groupId, role}...): counts are read on delivery.
    data jsonb not null,
    created_at timestamptz not null default now(),
    check ((group_id is null) <> (user_id is null))
);

create table realtime_events (
    id bigint primary key,
    group_id uuid,
    user_id uuid,
    kind text not null,
    data jsonb not null,
    -- When the change was made: the outbox row's `created_at`.
    occurred_at timestamptz not null,
    -- When it was numbered. Events are kept 15 minutes after this.
    created_at timestamptz not null default now(),
    check ((group_id is null) <> (user_id is null))
);

create index realtime_events_created_at_idx on realtime_events (created_at);

-- One row: the last number given out, and the key that seals cursors. The key is made here from
-- two random UUIDs (244 random bits), so every server of one database shares it.
create table realtime_state (
    singleton boolean primary key default true check (singleton),
    last_id bigint not null default 0,
    cursor_key bytea not null check (length(cursor_key) = 32)
);

insert into realtime_state (cursor_key)
values (decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'));
