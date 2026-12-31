-- Deactivating someone also revokes the invites they sent that are still pending: an invite
-- carries its inviter's authority, which ends with their account. (Their sessions were already
-- revoked by 0002's trigger, which this one replaces.)

drop trigger users_deactivated_revoke_sessions on users;
drop function revoke_sessions_of_deactivated_user();

create function revoke_access_of_deactivated_user() returns trigger
language plpgsql as $$
begin
    update sessions set revoked_at = now() where user_id = new.id and revoked_at is null;
    update invites set revoked_at = now()
        where invited_by = new.id and accepted_at is null and revoked_at is null;
    return new;
end;
$$;

create trigger users_deactivated_revoke_access
    after update of status on users
    for each row
    when (new.status = 'deactivated' and old.status is distinct from 'deactivated')
    execute function revoke_access_of_deactivated_user();
