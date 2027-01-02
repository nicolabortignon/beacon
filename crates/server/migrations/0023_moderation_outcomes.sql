-- Moderation outcomes reach people (Eltanin, part 3): see the "Part 3 of 3" section of
-- docs/plans/2027-01-01-eltanin-moderation.md.
--
-- Two notifications about a moderation case, written when it's decided: each reporter is told
-- their report was reviewed (`report_resolved`), and the author is told a moderator removed their
-- content (`content_removed`). Neither has a person to name: no actor, no moderator, no reporter.
-- They point at the case, which says what the content was, where, and what came of it; what a
-- notification shows of that (the group, a link, an excerpt) is decided when it's listed.
--
-- Rolling back (by hand, before going back to a release without it):
--   delete from notifications where case_id is not null;
--   then drop what's added below (`case_id`, `content_gone`, the checks and the index) and put
--   back 0021's checks and `actor_id not null`;
--   delete from _sqlx_migrations where version = 23;

alter table notifications alter column actor_id drop not null;
alter table notifications add column case_id uuid references moderation_cases (id) on delete cascade;

alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind in (
    'post_mention', 'comment_mention', 'post_comment', 'comment_reply', 'poll_closed',
    'followed_post_comment', 'group_admin_appointed', 'required_group_added',
    'report_resolved', 'content_removed'));

-- About a post (and maybe one of its comments), a group itself, or a moderation case: exactly one.
alter table notifications drop constraint notifications_subject_check;
alter table notifications add constraint notifications_subject_check
    check (num_nonnulls(post_id, group_id, case_id) = 1);
alter table notifications add constraint notifications_case_kind_check
    check ((case_id is not null) = (kind in ('report_resolved', 'content_removed')));
-- Someone did it, except for the case kinds, which name nobody.
alter table notifications add constraint notifications_actor_check
    check ((actor_id is null) = (kind in ('report_resolved', 'content_removed')));

-- A removal that found the content gone already (its author had deleted it, or it went with its
-- post, thread or conversation) removed nothing: its reporters read "the post is no longer there"
-- rather than "the post was removed". Only ever on a reporter's notification.
alter table notifications add column content_gone boolean not null default false;
alter table notifications add constraint notifications_content_gone_check
    check (not content_gone or kind = 'report_resolved');

-- One per person per case: a case has one report per person, and its author never reports it.
-- Also what Postgres checks when a case goes (removing sample data removes the cases about it).
create unique index notifications_case_once_idx on notifications (case_id, recipient_id)
    where case_id is not null;
