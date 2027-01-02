-- The organisation's logo (Fomalhaut part 3): a media row of two transparent squares, `large`
-- (192 px) and `thumb` (96 px), remade by the media worker from an upload. Null without a logo,
-- when clients show Beacon's wordmark. The logo's row is attached from the moment it becomes the
-- logo, so the clean-up never takes it; replacing or removing it detaches it, and the clean-up
-- deletes it 30 days later, when nothing references it any more.
alter table instance add column logo_media_id uuid references media (id);
