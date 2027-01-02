-- Nunki (see docs/plans/2027-01-02-nunki-deployment-stats.md): the Current deployment page's
-- numbers over time, the release history behind "deployed at", and running totals of media.

-- What the server used and stored, once a minute (kept 48 hours) and once an hour (kept 90
-- days), written by the sampler (crates/server/src/deployment/sampler.rs), one process at a time.
-- An hourly row averages memory, CPU, threads and connections over its hour, and keeps the last
-- value of the sizes and counts. Every figure is null when it couldn't be read.
create table deployment_samples (
    resolution text not null check (resolution in ('minute', 'hour')),
    -- The start of the minute or hour, in UTC.
    at timestamptz not null,
    memory_used_bytes bigint,
    process_memory_bytes bigint,
    cpu_percent double precision,
    threads integer,
    realtime_connections integer,
    database_connections integer,
    database_bytes bigint,
    media_bytes bigint,
    media_files bigint,
    volume_free_bytes bigint,
    volume_total_bytes bigint,
    people_active integer,
    people_total integer,
    groups_total integer,
    -- Postgres's live-row estimates (pg_stat_user_tables), not counts.
    posts_total bigint,
    messages_total bigint,
    -- Also the index every read, roll-up and deletion uses.
    primary key (resolution, at)
);

-- Each release that ran here: a row when a server of another version or commit than the newest
-- row's first samples. The newest 50 are kept.
create table deployments (
    id uuid primary key default uuidv7(),
    version text not null,
    commit text not null,
    -- When that server started.
    started_at timestamptz not null
);

create index deployments_started_idx on deployments (started_at desc);

-- The number and total size of media rows, kept by the triggers below, so the sampler never sums
-- the media table. One row.
create table media_totals (
    only_row boolean primary key default true check (only_row),
    files bigint not null,
    bytes bigint not null
);

insert into media_totals (files, bytes) select count(*), coalesce(sum(size), 0) from media;

-- Statement-level, with transition tables: a clean-up deleting a thousand rows updates the totals
-- once. The row is locked from the statement to the end of its transaction, so inserting and
-- deleting media stays in short transactions (it always has).
create function media_totals_inserted() returns trigger
language plpgsql as $$
begin
    update media_totals
    set files = files + (select count(*) from inserted),
        bytes = bytes + (select coalesce(sum(size), 0) from inserted);
    return null;
end;
$$;

create function media_totals_deleted() returns trigger
language plpgsql as $$
begin
    update media_totals
    set files = files - (select count(*) from deleted),
        bytes = bytes - (select coalesce(sum(size), 0) from deleted);
    return null;
end;
$$;

-- Media rows are updated often (attached, detached) and their sizes never, today: the totals row
-- is touched only when sizes change, so those updates never wait for it.
create function media_totals_updated() returns trigger
language plpgsql as $$
declare
    change bigint;
begin
    select coalesce((select sum(size) from after_update), 0)
         - coalesce((select sum(size) from before_update), 0)
    into change;
    if change <> 0 then
        update media_totals set bytes = bytes + change;
    end if;
    return null;
end;
$$;

create function media_totals_truncated() returns trigger
language plpgsql as $$
begin
    update media_totals set files = 0, bytes = 0;
    return null;
end;
$$;

create trigger media_totals_insert
    after insert on media
    referencing new table as inserted
    for each statement
    execute function media_totals_inserted();

create trigger media_totals_delete
    after delete on media
    referencing old table as deleted
    for each statement
    execute function media_totals_deleted();

create trigger media_totals_update
    after update on media
    referencing old table as before_update new table as after_update
    for each statement
    execute function media_totals_updated();

create trigger media_totals_truncate
    after truncate on media
    for each statement
    execute function media_totals_truncated();
