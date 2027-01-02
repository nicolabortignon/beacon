-- Password change, admin-issued reset links and a session lifetime cap (Hadar, follow-ups F1 and
-- F2 of the security baseline): see docs/plans/2027-01-02-hadar-passwords.md.
--
-- Rolling back (by hand, before going back to a release without it):
--   drop table password_resets;
--   alter table sessions drop column revoked_reason, drop column previous_token_hash,
--       drop column token_replaced_at;
--   put back 0003's revoke_access_of_deactivated_user() (sessions and invites only);
--   delete from _sqlx_migrations where version = 32;
-- Sessions capped below stay capped.

-- Why a session was ended, when a password change or reset ended it, so a device presenting it
-- again can be told "Your password was changed" rather than just "Sign in".
alter table sessions add column revoked_reason text
    check (revoked_reason in ('password_changed', 'password_reset'));

-- A password change gives the session making it a new token. A browser may have a request in
-- flight with the old cookie when the new one arrives: answered within a minute of the change, it
-- gets a plain 401 that leaves the (new) cookie alone, rather than one that clears it.
alter table sessions add column previous_token_hash bytea
    check (length(previous_token_hash) = 32);
alter table sessions add column token_replaced_at timestamptz;
create index sessions_previous_token_idx on sessions (previous_token_hash)
    where previous_token_hash is not null;

-- Reset links owners and admins create for someone who forgot their password, shared by hand
-- until Beacon sends email. Only the SHA-256 of each token is stored. A link works once, for a
-- day, while its issuer could still create it; a new one revokes the person's earlier ones.
create table password_resets (
    id uuid primary key default uuidv7(),
    user_id uuid not null references users (id) on delete cascade,
    issued_by uuid not null references users (id),
    token_hash bytea not null unique check (length(token_hash) = 32),
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_at timestamptz,
    revoked_at timestamptz
);

-- At most one open link per person: creating one revokes the earlier ones first (under the
-- console's lock), and this makes sure no path ever leaves two.
create unique index password_resets_one_open_idx on password_resets (user_id)
    where used_at is null and revoked_at is null;
create index password_resets_issuer_idx on password_resets (issued_by)
    where used_at is null and revoked_at is null;

-- Deactivating someone also revokes the reset links they issued, which carry their authority, and
-- the ones issued for them.
--
-- Locks: the deactivation has locked the person's row already (the console's `lock_target`), as a
-- password change, signing out other devices and using a reset link do before touching their
-- sessions or links, so those queue behind one another on that row. A link also concerns a
-- second person (who issued it, or who it's for), who may be changing their own password at the
-- same time: so links are locked in ID order first, as the server does everywhere.
create or replace function revoke_access_of_deactivated_user() returns trigger
language plpgsql as $$
begin
    perform 1 from password_resets
        where (issued_by = new.id or user_id = new.id) and used_at is null and revoked_at is null
        order by id for update;
    update password_resets set revoked_at = now()
        where (issued_by = new.id or user_id = new.id) and used_at is null and revoked_at is null;
    update sessions set revoked_at = now() where user_id = new.id and revoked_at is null;
    update invites set revoked_at = now()
        where invited_by = new.id and accepted_at is null and revoked_at is null;
    return new;
end;
$$;

-- The lifetime cap for the sessions there are: a web session ends 90 days after it was created
-- and a mobile one after 180, however much it's used. Older ones end now.
update sessions set expires_at = created_at + interval '90 days'
    where client = 'web' and expires_at > created_at + interval '90 days';
update sessions set expires_at = created_at + interval '180 days'
    where client = 'mobile' and expires_at > created_at + interval '180 days';
