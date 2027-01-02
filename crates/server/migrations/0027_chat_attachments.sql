-- Chat attachments (Bellatrix part 1): images and files on a chat message, through the uploads
-- posts use (see docs/plans/2027-01-01-bellatrix-chat-extras.md, "Attachments").
--
-- Only the members of the conversation whose history includes the message read them, while the
-- message isn't deleted; they can't be changed after sending.

-- The images and files of each message, in display order. An upload belongs to one post or one
-- message at most: `media.attached_at` says it's taken, and `media_id` is unique here.
create table chat_message_attachments (
    message_id uuid not null references chat_messages (id) on delete cascade,
    media_id uuid not null unique references media (id),
    position smallint not null check (position between 0 and 9),
    alt_text text not null default '' check (char_length(alt_text) <= 1000),
    primary key (message_id, media_id)
);

-- Media whose files nobody may read any more, to be deleted by the hourly clean-up once this has
-- passed: a chat attachment whose message went.
alter table media add column purge_at timestamptz;

-- The clean-up's search for them.
create index media_purge_idx on media (purge_at) where purge_at is not null;

-- However a message's attachment rows go (the conversation deleted when its last member leaves,
-- sample data removed, or a message deleted by its author once Bellatrix adds that), the media
-- they held is detached and due for purging at once, so no file outlives its message unseen.
create function purge_chat_attachments() returns trigger
language plpgsql as $$
begin
    update media set detached_at = coalesce(detached_at, now()), purge_at = now()
    where id in (select media_id from gone);
    return null;
end;
$$;

create trigger chat_message_attachments_purge
    after delete on chat_message_attachments
    referencing old table as gone
    for each statement
    execute function purge_chat_attachments();
