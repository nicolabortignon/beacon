-- Notifications (Alnilam): people are told when someone mentions them in a post or a comment,
-- comments on their post, replies to their comment, or closes a poll they voted in (see
-- docs/plans/2027-01-01-alnilam-notifications.md). Each is written with the action, in its
-- transaction.
--
-- Only who, what and where are stored. What a notification shows (the excerpt, the actor's and
-- the group's names) is read when it's listed, and so is whether it shows at all: one about a
-- deleted post or comment, or in a group its recipient can no longer read, is hidden.

create table notifications (
    id uuid primary key default uuidv7(),
    recipient_id uuid not null references users (id) on delete cascade,
    kind text not null check (kind in (
        'post_mention', 'comment_mention', 'post_comment', 'comment_reply', 'poll_closed')),
    -- Who did it. Never the recipient: nobody is told about their own actions.
    actor_id uuid not null references users (id) on delete cascade,
    post_id uuid not null references posts (id) on delete cascade,
    -- The comment it's about, on the same post: set for the comment kinds, null for the others.
    comment_id uuid,
    created_at timestamptz not null default now(),
    -- When the recipient first marked it read; null while unread.
    read_at timestamptz,
    foreign key (comment_id, post_id) references comments (id, post_id) on delete cascade,
    check ((comment_id is not null)
           = (kind in ('comment_mention', 'post_comment', 'comment_reply'))),
    check (recipient_id <> actor_id)
);

-- A person's notifications, newest first; and their unread ones, for counting and marking.
create index notifications_recipient_idx on notifications (recipient_id, id desc);
create index notifications_unread_idx on notifications (recipient_id, id) where read_at is null;

-- At most one notification per person per comment, whatever the kinds (writers insert the most
-- specific kind first), and one per person per post for each post kind.
create unique index notifications_comment_once_idx on notifications (recipient_id, comment_id)
    where comment_id is not null;
create unique index notifications_post_once_idx on notifications (recipient_id, kind, post_id)
    where comment_id is null;

-- Retention: the hourly clean-up deletes notifications older than 90 days.
create index notifications_created_idx on notifications (created_at);

-- Removing sample data deletes people, posts and comments, and each deleted row cascades here.
create index notifications_actor_idx on notifications (actor_id);
create index notifications_post_idx on notifications (post_id);
create index notifications_comment_idx on notifications (comment_id) where comment_id is not null;

-- Polls written before this release that will close by themselves tell their voters too: the
-- job that does it for new polls, due when each closes.
insert into jobs (kind, payload, dedupe_key, run_at)
select 'poll.notify_closed', jsonb_build_object('post', post_id), post_id::text, closes_at
from polls
where closed_at is null and closes_at > now()
on conflict do nothing;
