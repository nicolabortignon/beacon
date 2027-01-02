-- Reporting content, and the moderation queue (Eltanin): see
-- docs/plans/2027-01-01-eltanin-moderation.md.
--
-- Reports about the same item gather in one open case, which moderators decide: dismiss, or
-- remove the content (a soft delete, marked as a moderator's). Each report keeps what was
-- reported as it was then (a snapshot), shared while the item isn't edited. Cases and reports are
-- never deleted by moderators.

create table moderation_cases (
    id uuid primary key default uuidv7(),
    content_kind text not null check (content_kind in ('post', 'comment', 'message')),
    -- The reported item's ID, kept even once the item itself is erased.
    content_id uuid not null,
    -- A post: itself. A comment: its post. Posts and comments are only ever hard-deleted with
    -- sample data, and their cases go with them.
    post_id uuid references posts (id) on delete cascade,
    comment_id uuid references comments (id) on delete cascade,
    -- A chat message. A group conversation is deleted when its last member leaves; the case and
    -- its snapshots stay (the item is then gone), so leaving can't erase a report.
    message_id uuid references chat_messages (id) on delete set null,
    -- Where a post or comment is: its group decides which group moderators see the case.
    group_id uuid references groups (id) on delete cascade,
    -- Where a message is: only the conversation's kind, never which conversation.
    conversation_kind text check (conversation_kind in ('direct', 'group')),
    -- Who wrote the item: never shown the case. People are only ever hard-deleted with sample
    -- data, and cases about what they wrote go with them.
    author_id uuid not null references users (id) on delete cascade,
    status text not null default 'open' check (status in ('open', 'resolved')),
    opened_at timestamptz not null default now(),
    last_reported_at timestamptz not null default now(),
    resolved_at timestamptz,
    resolved_by uuid references users (id),
    outcome text check (outcome in ('removed', 'dismissed')),
    -- The moderator's note on their decision.
    note text check (char_length(note) between 1 and 500),
    check (case content_kind
        when 'post' then post_id = content_id and comment_id is null and message_id is null
                         and group_id is not null and conversation_kind is null
        when 'comment' then comment_id = content_id and post_id is not null
                            and message_id is null and group_id is not null
                            and conversation_kind is null
        when 'message' then (message_id is null or message_id = content_id) and post_id is null
                            and comment_id is null and group_id is null
                            and conversation_kind is not null
    end),
    check ((status = 'resolved')
           = (resolved_at is not null and resolved_by is not null and outcome is not null)),
    check (status = 'resolved' or note is null)
);

-- One open case per item: a report joins it, or opens it.
create unique index moderation_cases_one_open_idx on moderation_cases (content_id)
    where status = 'open';
-- The queue: open cases oldest first; resolved ones most recently resolved first; and a group's,
-- for its moderators.
create index moderation_cases_open_idx on moderation_cases (id) where status = 'open';
create index moderation_cases_resolved_idx on moderation_cases (resolved_at desc, id desc)
    where status = 'resolved';
create index moderation_cases_group_idx on moderation_cases (group_id, status, id)
    where group_id is not null;
-- What Postgres checks when posts, comments, messages and people are deleted.
create index moderation_cases_post_idx on moderation_cases (post_id) where post_id is not null;
create index moderation_cases_comment_idx on moderation_cases (comment_id)
    where comment_id is not null;
create index moderation_cases_message_idx on moderation_cases (message_id)
    where message_id is not null;
create index moderation_cases_author_idx on moderation_cases (author_id);
create index moderation_cases_resolved_by_idx on moderation_cases (resolved_by)
    where resolved_by is not null;

-- What was reported, as it was: the content's own words and times, its attachments' metadata
-- (never the files) and a poll's options. Reports share one while the item isn't edited.
create table content_snapshots (
    id uuid primary key default uuidv7(),
    case_id uuid not null references moderation_cases (id) on delete cascade,
    taken_at timestamptz not null default now(),
    -- Beacon Markdown.
    body text not null,
    attachments jsonb not null default '[]' check (jsonb_typeof(attachments) = 'array'),
    poll_options jsonb check (poll_options is null or jsonb_typeof(poll_options) = 'array'),
    content_created_at timestamptz not null,
    content_edited_at timestamptz
);

create index content_snapshots_case_idx on content_snapshots (case_id, taken_at);

-- One person's report. One per person per case, so one open report per person per item.
create table content_reports (
    id uuid primary key default uuidv7(),
    case_id uuid not null references moderation_cases (id) on delete cascade,
    reporter_id uuid not null references users (id) on delete cascade,
    reason text not null check (reason in (
        'spam', 'harassment', 'hate', 'violence', 'misinformation', 'other')),
    note text check (char_length(note) between 1 and 500),
    snapshot_id uuid not null references content_snapshots (id) on delete cascade,
    created_at timestamptz not null default now(),
    unique (case_id, reporter_id)
);

create index content_reports_reporter_idx on content_reports (reporter_id);
create index content_reports_snapshot_idx on content_reports (snapshot_id);

-- Removed by a moderator: deleted, and marked so the tombstone can say so.
alter table posts add column removed_by_moderator boolean not null default false;
alter table posts add constraint posts_removed_check
    check (not removed_by_moderator or deleted_at is not null);
alter table comments add column removed_by_moderator boolean not null default false;
alter table comments add constraint comments_removed_check
    check (not removed_by_moderator or deleted_at is not null);

-- Chat messages can be deleted now, by moderators: the row stays as a tombstone in its place
-- (its body is kept but never served), with the same columns as posts and comments.
alter table chat_messages add column deleted_at timestamptz;
alter table chat_messages add column deleted_by uuid references users (id);
alter table chat_messages add column removed_by_moderator boolean not null default false;
alter table chat_messages add constraint chat_messages_deleted_check
    check ((deleted_at is null) = (deleted_by is null)
           and (not removed_by_moderator or deleted_at is not null));
-- What Postgres checks when people are deleted (removing sample data deletes its people).
create index chat_messages_deleted_by_idx on chat_messages (deleted_by)
    where deleted_by is not null;
