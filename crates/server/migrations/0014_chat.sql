-- Chat (Arcturus): one-to-one and group conversations, messages in Beacon Markdown, and each
-- member's "last read" marker (see docs/plans/2027-01-01-arcturus-chat-server.md).
--
-- Only members read a conversation or learn that it exists; organisation admins get no
-- exception. Every chat write locks its conversation's row first, so messages are numbered
-- (`seq`) in commit order with no gaps, and membership changes queue with sends.

create table conversations (
    id uuid primary key,
    kind text not null check (kind in ('direct', 'group')),
    -- Groups only; null is unnamed (clients name it after its members).
    name text check (name is null or kind = 'group'),
    -- A one-to-one's two people, the lower ID first: one conversation per pair.
    direct_low uuid references users (id),
    direct_high uuid references users (id),
    -- The last message's number; the next one gets last_seq + 1.
    last_seq bigint not null default 0,
    created_at timestamptz not null default now(),
    -- Written by sample data, and removed with it, whole.
    is_sample boolean not null default false,
    check ((kind = 'direct') = (direct_low is not null and direct_high is not null)),
    check (direct_low < direct_high),
    unique (direct_low, direct_high)
);

-- What Postgres checks when a person is deleted (removing sample data deletes its people);
-- direct_low leads the unique index.
create index conversations_direct_high_idx on conversations (direct_high)
    where direct_high is not null;

create table conversation_members (
    conversation_id uuid not null references conversations (id) on delete cascade,
    user_id uuid not null references users (id),
    -- One-to-ones have no roles: both people are members.
    role text not null check (role in ('admin', 'member')),
    joined_at timestamptz not null default now(),
    -- They see the messages numbered above this: the conversation's last_seq when they joined.
    history_from bigint not null,
    -- Read up to this message number; it never moves back.
    last_read_seq bigint not null,
    primary key (conversation_id, user_id),
    check (last_read_seq >= history_from)
);

-- A person's conversations.
create index conversation_members_user_idx on conversation_members (user_id);

create table chat_messages (
    id uuid primary key,
    conversation_id uuid not null references conversations (id) on delete cascade,
    -- Its number in the conversation: 1, 2, 3... in commit order.
    seq bigint not null check (seq > 0),
    author_id uuid not null references users (id),
    -- Beacon Markdown.
    body text not null,
    -- Repeating a send with the same key, to the same conversation, returns the message already
    -- sent. Keys are per conversation, so a key says nothing about conversations elsewhere.
    idempotency_key text check (idempotency_key ~ '^[!-~]{1,64}$'),
    created_at timestamptz not null default now(),
    unique (conversation_id, seq),
    unique (conversation_id, author_id, idempotency_key)
);

-- What Postgres checks when a person is deleted (removing sample data deletes its people).
create index chat_messages_author_idx on chat_messages (author_id);

-- The realtime stream gets a third kind of event: about a conversation, delivered to whoever is
-- a member when it's delivered. Exactly one of the three is set.
alter table realtime_outbox add column conversation_id uuid;
alter table realtime_outbox drop constraint realtime_outbox_check;
alter table realtime_outbox add constraint realtime_outbox_scope_check
    check (num_nonnulls(group_id, user_id, conversation_id) = 1);

alter table realtime_events add column conversation_id uuid;
alter table realtime_events drop constraint realtime_events_check;
alter table realtime_events add constraint realtime_events_scope_check
    check (num_nonnulls(group_id, user_id, conversation_id) = 1);
