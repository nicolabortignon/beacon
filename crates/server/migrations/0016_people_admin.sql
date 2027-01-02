-- Enif, part 1 (see docs/plans/2027-01-01-enif-admin-people.md): invited people.
--
-- Inviting someone now creates their person, with the status 'invited', and the invite points at
-- it. Accepting the invite makes that person an active account, keeping what was set (part 2's
-- import sets names, jobs and managers before people join). Invited people are hidden wherever
-- people are listed, as deactivated people are: those lists ask for status = 'active'.

alter table users drop constraint users_status_check;
alter table users add constraint users_status_check
    check (status in ('active', 'invited', 'deactivated'));
-- An invite link is a bearer credential, so it never carries the owner role.
alter table users add constraint users_invited_not_owner_check
    check (status <> 'invited' or org_role <> 'owner');

-- The invited person. Revoking their invite deletes them (they never joined); the invite stays
-- as history, labelled by its email address.
alter table invites add column user_id uuid references users (id) on delete set null;
create index invites_user_idx on invites (user_id) where user_id is not null;

-- Each address with an open invite (not accepted, revoked or expired) gets its invited person,
-- with the newest invite's role, and every open invite for the address points at them, so each
-- link still works and revoking any of them removes the person. Their name is empty until they
-- accept.
with pending as (
    select distinct on (lower(i.email::text)) i.id, i.email, i.org_role, i.created_at
    from invites i
    where i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
      and not exists (select 1 from users u where u.email = i.email)
    order by lower(i.email::text), i.created_at desc, i.id desc
),
invited as (
    insert into users (id, email, display_name, org_role, status, created_at, updated_at)
    select uuidv7(), p.email, '', p.org_role, 'invited', p.created_at, p.created_at
    from pending p
    returning id, email
)
update invites i set user_id = invited.id
from invited
where i.email = invited.email
  and i.accepted_at is null and i.revoked_at is null and i.expires_at > now();

-- The admin console's list: everyone, whatever their status, by name, and people without a name
-- yet by their email address. (The directory's index holds active people only.)
create index users_people_admin_idx
    on users (lower(coalesce(nullif(display_name, ''), email::text)), id);

-- The list's "last active" is each person's latest session, revoked and expired ones included
-- (sign-outs revoke): 0002's index held live sessions only. This one holds them all; a session's
-- user never changes, so refreshing last_seen_at stays a cheap in-place update.
drop index sessions_user_idx;
create index sessions_user_idx on sessions (user_id);
