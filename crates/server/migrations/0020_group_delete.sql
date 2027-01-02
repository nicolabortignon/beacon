-- Fomalhaut, part 2 (see docs/plans/2027-01-02-fomalhaut-admin-groups.md): deleting groups, and
-- telling someone appointed as a group's admin.
--
-- Deleting a group is soft: it only sets when and by whom. Its members, posts, comments, saves,
-- requests to join, announcements and notifications all stay, hidden from everyone
-- (policy::see_group, and sql_group_live! in every list), so restoring it brings everything back
-- as it was. A retention job will remove groups deleted more than 30 days ago (post-MVP); until
-- then they stay restorable from Admin › Groups.

alter table groups
    add column deleted_at timestamptz,
    add column deleted_by uuid references users (id) on delete set null,
    add constraint groups_deleted_by_check check (deleted_by is null or deleted_at is not null);

-- A notification is about a post (and maybe one of its comments), or about a group itself: "Ana
-- made you an admin of Design". Exactly one of the two is set, and the group is set for the
-- group kinds only.
alter table notifications alter column post_id drop not null;
alter table notifications add column group_id uuid references groups (id) on delete cascade;
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind in (
    'post_mention', 'comment_mention', 'post_comment', 'comment_reply', 'poll_closed',
    'followed_post_comment', 'group_admin_appointed'));
alter table notifications add constraint notifications_subject_check
    check ((post_id is null) <> (group_id is null));
alter table notifications add constraint notifications_group_kind_check
    check ((group_id is not null) = (kind = 'group_admin_appointed'));

-- Removing sample data deletes sample groups, and each deleted group cascades here.
create index notifications_group_idx on notifications (group_id) where group_id is not null;
