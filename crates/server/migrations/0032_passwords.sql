-- Password change, admin-issued reset links and a session lifetime cap (Hadar, follow-ups F1 and
-- F2 of the security baseline): see docs/plans/2027-01-02-hadar-passwords.md.
--
-- Rolling back (by hand, before going back to a release without it):
--   drop table password_resets;
--   alter table sessions drop column revoked_reason;
--   put back 0003's revoke_access_of_deactivated_user() (sessions and invites only);
--   delete from _sqlx_migrations where version = 32;
-- Sessions capped below stay capped.

-- Why a session was ended, when a password change or reset ended it, so a device presenting it
-- again can be told "Your password was changed" rather than just "Sign in".
alter table sessions add column revoked_reason text
    check (revoked_reason in ('password_changed', 'password_reset'));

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

create index password_resets_user_idx on password_resets (user_id)
    where used_at is null and revoked_at is null;
create index password_resets_issuer_idx on password_resets (issued_by)
    where used_at is null and revoked_at is null;

-- Deactivating someone also revokes the reset links they issued, which carry their authority, and
-- the ones issued for them. The links go first: a password change locks a person's links before
-- their sessions, so this keeps the same order and the two queue rather than deadlock.
create or replace function revoke_access_of_deactivated_user() returns trigger
language plpgsql as $$
begin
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
