-- Extensions used across the schema.
create extension if not exists pg_trgm; -- trigram matching: typo-tolerant name search, typeahead
create extension if not exists citext;  -- case-insensitive text: unique emails and handles

-- The single row describing this Beacon instance; first-run setup fills it in.
create table instance (
    id smallint primary key default 1 check (id = 1),
    name text,
    setup_completed_at timestamptz,
    created_at timestamptz not null default now()
);

insert into instance default values;
