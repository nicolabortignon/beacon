-- Saving, following and muting posts (Alpheratz; see docs/plans/2027-01-01-alpheratz-save-follow.md).
-- Each is one person's own, never shown to anyone else.

-- A person's saved posts. The ID is given when the post is saved (UUIDv7), so it orders the Saved
-- list, most recently saved first, and pages it.
create table saved_posts (
    id uuid primary key default uuidv7(),
    user_id uuid not null references users (id) on delete cascade,
    post_id uuid not null references posts (id) on delete cascade,
    created_at timestamptz not null default now(),
    unique (user_id, post_id)
);

create index saved_posts_list_idx on saved_posts (user_id, id desc);
-- Deleting a post deletes its saves; removing sample data cascades here.
create index saved_posts_post_idx on saved_posts (post_id);

-- How much a post tells a person: 'following' (about new comments), 'unfollowed' (only what's
-- addressed to them), or 'muted' (nothing). No row: not following. Authors and commenters follow
-- automatically, unless they've chosen otherwise.
create table post_subscriptions (
    post_id uuid not null references posts (id) on delete cascade,
    user_id uuid not null references users (id) on delete cascade,
    state text not null check (state in ('following', 'unfollowed', 'muted')),
    updated_at timestamptz not null default now(),
    -- A post's followers, when a comment is written; a page of posts' viewer fields.
    primary key (post_id, user_id)
);

-- Removing sample people cascades here.
create index post_subscriptions_user_idx on post_subscriptions (user_id);

-- Followers of a post hear about its new comments.
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind in (
    'post_mention', 'comment_mention', 'post_comment', 'comment_reply', 'poll_closed',
    'followed_post_comment'));
alter table notifications drop constraint notifications_check;
alter table notifications add constraint notifications_comment_check check ((comment_id is not null)
    = (kind in ('comment_mention', 'post_comment', 'comment_reply', 'followed_post_comment')));

-- Everyone follows what they've already written or commented on.
insert into post_subscriptions (post_id, user_id, state)
select id, author_id, 'following' from posts where deleted_at is null
on conflict do nothing;

insert into post_subscriptions (post_id, user_id, state)
select distinct c.post_id, c.author_id, 'following'
from comments c join posts p on p.id = c.post_id
where c.deleted_at is null and p.deleted_at is null
on conflict do nothing;
