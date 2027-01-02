-- Peacock, part 2: the organisation's owners and admins read every group, secret ones included,
-- and join a secret group straight away. Joining one tells its members: "Ana Lima used their
-- admin rights to join Board" (`org_admin_joined`), a notification about the group itself, as
-- group_admin_appointed (0020) and required_group_added (0021) are. Its actor is who joined.
--
-- Rolling back by hand: `delete from notifications where kind = 'org_admin_joined';`, the two
-- checks as 0023 and 0021 left them, then this migration's row in `_sqlx_migrations`.
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind in (
    'post_mention', 'comment_mention', 'post_comment', 'comment_reply', 'poll_closed',
    'followed_post_comment', 'group_admin_appointed', 'required_group_added',
    'report_resolved', 'content_removed', 'org_admin_joined'));
alter table notifications drop constraint notifications_group_kind_check;
alter table notifications add constraint notifications_group_kind_check
    check ((group_id is not null)
           = (kind in ('group_admin_appointed', 'required_group_added', 'org_admin_joined')));
