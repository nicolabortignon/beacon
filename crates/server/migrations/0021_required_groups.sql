-- Gacrux (see docs/plans/2027-01-02-gacrux-required-groups.md): required groups. Owners and
-- admins make a group required for everyone (every active person, and whoever becomes active
-- later; in a real group, never sample people) or for chosen people; the people it covers are
-- members, and can't leave or be removed until it's no longer required.
--
-- Who set it and when is in the audit log (group.required_set and the rest); these tables keep
-- only what the rules need. The company group and archived groups are never required, and a
-- required group can't be archived: the code checks both, under the group's lock.

create table group_requirements (
    group_id uuid primary key references groups (id) on delete cascade,
    scope text not null check (scope in ('everyone', 'people')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- The chosen people of a requirement for chosen people (none for everyone). People stay on a
-- list when they're deactivated, so reactivating them brings the requirement back.
create table group_required_people (
    group_id uuid not null references group_requirements (group_id) on delete cascade,
    user_id uuid not null references users (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (group_id, user_id)
);

-- Removing sample people (and revoking an invited person) deletes users, which cascades here.
create index group_required_people_user_idx on group_required_people (user_id);
