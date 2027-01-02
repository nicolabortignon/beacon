-- Sharing a group chat's history (Bellatrix, part 7; see "Sharing a group chat's history" in
-- docs/plans/2027-01-01-bellatrix-chat-extras.md).
--
-- Whoever adds people to a group chooses whether they can read what was said before: the chat's
-- history, as far back as the adder can read (`history_from` is lowered to the adder's), or only
-- new messages (the default, as before). The choice is stored with who made it, so everyone in
-- the conversation can see it, and the point where they joined (`joined_seq`) is kept apart from
-- where their history starts, since new messages reach them live only from there on.

alter table conversation_members
    -- What they can read: everything since it began ('from_start': a one-to-one's two people, a
    -- group's first members); added later with the chat's history ('shared'); or added later
    -- with only the messages sent from then on ('since_joining').
    add column history text not null default 'from_start'
        check (history in ('from_start', 'shared', 'since_joining')),
    -- The conversation's last_seq when they joined; it never changes. Live `message.created`
    -- reaches them only for messages numbered above it, whatever their history.
    add column joined_seq bigint not null default 0,
    -- Who added them; null for the first members, for people added before this migration, and
    -- once that person's account is deleted (sample data).
    add column added_by uuid references users (id) on delete set null;

-- Backfill: before sharing, where someone's history started was where they joined; and a
-- group's first members share its creation's transaction time (as do a one-to-one's two people
-- and all sample data), so anyone who joined after it was made was added later.
-- backfill:start
update conversation_members m
set joined_seq = m.history_from,
    history = case when c.kind = 'group' and m.joined_at > c.created_at
                   then 'since_joining' else 'from_start' end
from conversations c
where c.id = m.conversation_id;
-- backfill:end

-- checks:start
alter table conversation_members
    -- Sharing reaches back, never forward.
    add constraint conversation_members_history_joined_check check (history_from <= joined_seq),
    -- The "last read" marker starts where they joined and never moves back.
    add constraint conversation_members_joined_read_check check (joined_seq <= last_read_seq),
    -- Only sharing reaches back before joining.
    add constraint conversation_members_shared_check
        check (history = 'shared' or history_from = joined_seq),
    -- The first members joined before anything was said.
    add constraint conversation_members_from_start_check
        check (history <> 'from_start' or joined_seq = 0);
-- checks:end

-- What Postgres checks when a person is deleted (removing sample data deletes its people).
create index conversation_members_added_by_idx on conversation_members (added_by)
    where added_by is not null;
