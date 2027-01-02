-- Chat message actions (Bellatrix part 4): reactions, replies, editing and deleting your own
-- messages (see docs/plans/2027-01-01-bellatrix-chat-extras.md, "Reactions" to "Deleting").
--
-- Deleting builds on Eltanin's columns (`deleted_at`, `deleted_by`, `removed_by_moderator`): an
-- author's deletion erases the message in place, leaving a tombstone; a moderator's removal keeps
-- the body (never served), as before.

-- When its author last edited it, or null. The old text isn't kept.
alter table chat_messages add column edited_at timestamptz;

-- The message it quotes, in the same conversation (checked in code, on sending). Only removing
-- sample data deletes a message row outright: real replies then keep their text, and lose the
-- quote.
alter table chat_messages add column reply_to_id uuid references chat_messages (id) on delete set null;
alter table chat_messages add constraint chat_messages_reply_check check (reply_to_id <> id);

-- An author's deletion erases what it said: the body, the quote and the edit time. A moderator's
-- removal keeps them, never served.
alter table chat_messages add constraint chat_messages_erased_check
    check (deleted_at is null or removed_by_moderator
           or (body = '' and reply_to_id is null and edited_at is null));

-- What Postgres checks when a quoted message is deleted (sample data).
create index chat_messages_reply_to_idx on chat_messages (reply_to_id) where reply_to_id is not null;

-- Reactions to messages: the seven posts use, at most one per person on each message. Loading a
-- page's reactions and "who reacted" read the primary key (at most 250 people per message).
create table chat_reactions (
    message_id uuid not null references chat_messages (id) on delete cascade,
    user_id uuid not null references users (id),
    reaction text not null
        check (reaction in ('like', 'love', 'celebrate', 'thanks', 'insightful', 'funny', 'sad')),
    created_at timestamptz not null default now(),
    primary key (message_id, user_id)
);

-- What Postgres checks when a person is deleted (removing sample data deletes its people).
create index chat_reactions_user_idx on chat_reactions (user_id);
