-- The audit log viewer (Elnath): owners and admins read the log newest first, a page at a time,
-- filtered by action, by who acted, by what it was about and by time. Each filter gets an index
-- that also keeps the log's order (created_at desc, id desc), so a page is read off the index
-- without sorting the matching entries. Time alone uses audit_log_created_idx (0002).

create index audit_log_action_idx on audit_log (action, created_at desc, id desc);

-- Also what Postgres checks when a person is deleted (removing sample data deletes its people).
create index audit_log_actor_idx on audit_log (actor_user_id, created_at desc, id desc);

-- Replaces the (target_type, target_id) index, which this one covers.
drop index audit_log_target_idx;
create index audit_log_target_idx on audit_log (target_type, target_id, created_at desc, id desc);
