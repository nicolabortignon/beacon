-- Unread in step, read receipts and the mention marker (Betelgeuse, part 1; see
-- docs/plans/2027-01-01-betelgeuse-chat-presence.md, "Data model").
--
-- Two switches of each person's own (`/me/preferences`), both on to begin with; each member's
-- newest message, so a receipt and the authors a reader's marker passes are read from the 250 or
-- fewer membership rows of a conversation, never from its messages; and who each message mentions.

alter table users
    -- Whether others see when this person is active in Beacon (presence, kept in memory only).
    add column share_presence boolean not null default true,
    -- Whether this person's reading counts in others' receipts; off, they get none for their own
    -- messages either.
    add column share_read_receipts boolean not null default true,
    -- Bumped with every write of `share_presence`, in commit order (the row's lock orders them),
    -- so the realtime hub applies changes in that order, whatever order they reach it in.
    add column presence_version bigint not null default 0;

-- The member's newest message that isn't deleted (0 for none): set on sending, moved back when it's
-- deleted (to the newest left among the conversation's last 1,000), and, for someone added to a
-- group, their newest in the history they're given. Receipts read it only when it's in their history.
alter table conversation_members add column last_sent_seq bigint not null default 0
    check (last_sent_seq >= 0);

-- backfill:start
update conversation_members m
set last_sent_seq = newest.seq
from (select conversation_id, author_id, max(seq) as seq
      from chat_messages
      where deleted_at is null
      group by conversation_id, author_id) newest
where newest.conversation_id = m.conversation_id and newest.author_id = m.user_id;
-- backfill:end

-- The people a message mentions who were in its conversation when it was sent (or edited), the
-- sender left out; with a reply, the quoted message's author too, if it's in their history. They
-- go with their message (deleting it deletes them; so does an edit, which writes them again) and
-- with their person (removing sample data deletes them first).
create table chat_mentions (
    message_id uuid not null references chat_messages (id) on delete cascade,
    user_id uuid not null references users (id),
    -- Copied from the message and never changed, so the list's mention marker is one probe.
    conversation_id uuid not null,
    seq bigint not null,
    primary key (message_id, user_id)
);

-- The mention marker ("an unread message mentions you"), and deleting a person (sample data).
create index chat_mentions_user_idx on chat_mentions (user_id, conversation_id, seq);
