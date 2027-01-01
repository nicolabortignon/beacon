-- Each person's own preferences (Menkent). For now just the colour theme: 'system' follows the
-- device's light or dark setting, and is where everyone starts. Only the person themselves can
-- read or change it (`/me/preferences`); it isn't part of their profile.

alter table users add column theme text not null default 'system'
    check (theme in ('system', 'light', 'dark'));
