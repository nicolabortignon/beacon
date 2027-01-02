-- Profile photos (Canopus slice 3). A photo is a media row of two JPEG squares cropped from the
-- centre, `large` (up to 512 px) and `thumb` (128 px), remade by the media worker from one of the
-- person's uploads. The row is attached from the moment it becomes the photo, so the clean-up
-- never takes it; replacing or removing it detaches it (it stops being served at once), and the
-- clean-up deletes it 30 days later, when nothing references it any more. Null without a photo,
-- when clients show the person's initials. Every query that lists people already reads `users`,
-- so the photo comes with them, with no join.
alter table users add column photo_media_id uuid references media (id) on delete set null;
-- One person per photo, and how serving finds whose photo a media row is. It must stay partial:
-- Postgres counts a column under a full (non-partial) unique index as a key column, so every
-- update of `photo_media_id` would lock the person's row `for update`, and chat's `for key share`
-- reads of people (and every foreign key check on `users`) would wait for it.
create unique index users_photo_idx on users (photo_media_id) where photo_media_id is not null;

-- For Dubhe (the Entra sync), decided by the owner: where the current photo came from, and
-- whether an owner or admin removed the last one. A person's own upload wins over Entra's
-- (`upload` is never replaced by `entra`); an admin's removal blocks Entra's photo until the
-- person uploads one of their own, which clears it. Canopus only ever writes `upload`.
-- No check ties `photo_source` to `photo_media_id`: `on delete set null` clears the photo when
-- its media row goes, and such a check would then refuse the delete. `photo_source` means
-- something only while `photo_media_id` is set, and readers treat it so.
alter table users add column photo_source text check (photo_source in ('upload', 'entra'));
alter table users add column photo_removed_by_admin_at timestamptz;
