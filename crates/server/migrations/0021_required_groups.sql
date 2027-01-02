-- Gacrux (see docs/plans/2027-01-02-gacrux-required-groups.md): required groups. Owners and
-- admins make a group required for everyone (every active person, and whoever becomes active
-- later; never across the sample line: real people for a real group, sample people for a sample
-- group) or for chosen people; the people it covers are members, and can't leave or be removed
-- until it's no longer required. Everyone a requirement adds is told (required_group_added).
--
-- The audit log keeps the history (group.required_set and the rest); these tables keep only what
-- the rules and the notifications need. The company group and archived groups are never
-- required, and a required group can't be archived: the code checks both, under the group's
-- lock. A deleted group keeps its requirement, inert, until it's restored.

create table group_requirements (
    group_id uuid primary key references groups (id) on delete cascade,
    scope text not null check (scope in ('everyone', 'people')),
    -- Whoever last set or changed it: the people it adds later are told it was them.
    set_by uuid references users (id) on delete set null,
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

-- "Ana Lima added you to the required group Design": about the group itself, as
-- group_admin_appointed is (Fomalhaut part 2, 0020).
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind in (
    'post_mention', 'comment_mention', 'post_comment', 'comment_reply', 'poll_closed',
    'followed_post_comment', 'group_admin_appointed', 'required_group_added'));
alter table notifications drop constraint notifications_group_kind_check;
alter table notifications add constraint notifications_group_kind_check
    check ((group_id is not null) = (kind in ('group_admin_appointed', 'required_group_added')));
