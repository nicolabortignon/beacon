# Changelog

All notable changes to Beacon are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

Each release opens with a one-line summary: a sentence under its heading, before its first section, which the web app's "What's new" page shows as the release's highlight. Write it under "Unreleased" with the entries; `scripts/release.sh` moves it to the new version with them. Leave web addresses out: the web app builds this whole file in, and its build refuses addresses of other sites.

## [Unreleased]

## [0.0.81] - 2027-01-02

Peacock, part 2 of 4: owners and admins see every group. Your organisation's owners and admins can now open every group, secret groups included, and read it as its members do, without joining.

### Added
- Owners and admins can join a secret group straight away, as they already join closed groups. Joining is recorded in the audit log (now with the group's privacy), and the group's members get a notification saying who joined. The same happens when a requirement adds an owner or admin to a secret group (recorded "via requirement"), so requiring a group is never a quiet way in.
- When an owner or admin opens a secret group they aren't in (its page, its posts, its members, or a post or its comments by link), or sees its posts in a hashtag's posts or their Saved list, that's recorded in the audit log as "Read a secret group as an organisation admin", at most once an hour for each group. Search results, notifications and closed groups aren't recorded.
- The API: the notification kind `org_admin_joined`, the audit action `group.read_as_org_admin`, and `privacy` in `group.joined_as_org_admin`'s details (with an automatic migration on upgrade). The words that say who can see a group changed first, in 0.0.76 (part 1); the web and mobile apps' own changes follow in parts 3 and 4.

### Changed
- Secret groups are no longer hidden from the organisation's owners and admins: they can find them (in Discover, search and hashtags), see who's in them and read their posts, comments and polls, with live updates. They can't post, comment, react or vote without joining; trying says so instead of "not found". Closed groups' posts are readable by them too. Their home feed and "Your groups" still show only the groups they're in. Plain members outside a secret group still can't find it at all, and chats stay private to the people in them.
- Admin › Groups and the audit log name secret groups and show their member counts and details, and every console action works on them as on any other group, without joining. Moderation cases in a secret group name the group.
- Owners and admins who are mentioned in a secret or closed group, or follow a post there, are notified as anyone reading an open group is, and their views count in "Seen by" as anyone's do.

## [0.0.80] - 2027-01-02

Chat on the server can show who is typing and who is active right now (Betelgeuse, part 2 of 6: typing and presence (server)); nothing shows until the apps are updated.

### Added
- Typing and presence over the realtime stream (not yet in the apps): the apps can say when someone is typing in a conversation, seen only by its other members, and watch whether colleagues are active in Beacon right now. Neither is ever stored, and Beacon keeps no "last seen".
- The API: the realtime stream takes four client messages, `typing.start`, `typing.stop`, `presence.set` and `presence.watch` (up to 50 people), and sends `typing.started`, `typing.stopped`, `presence` and `presence.changed`, which are never stored or replayed and don't move the cursor (`presence` may also come unasked, to correct an app that missed a change). Client messages may be up to 4 KiB (was 1 KiB), 60 a minute in bursts of 20; a socket sending more than 120 in a minute is closed with `1008`. `@beacon/realtime` gains `send`, `setPresence` and `watchPresence`, and `@beacon/core`'s `CHAT_LIMITS` the typing and presence timings.

## [0.0.79] - 2027-01-02

Fixes from a hands-on check of the web app: empty admin tables show their message, profiles no longer scroll sideways, and focus goes where it should after a mistake (Hadar).

### Fixed
- Admin tables show their empty and no-results messages again: Reports with nothing open, Admin › People and Groups when a search finds no one, the audit log's filters, an import preview and the deployment table had shrunk to a thin line.
- A profile whose reporting line has four or more people no longer scrolls sideways, at any width (WCAG 1.4.10). A moderation case's and a conversation's breadcrumbs can't widen the page either; on the narrowest screens the end of a long last crumb is cut, as the heading under it says it in full.
- After reacting to a post or comment, the reaction's emoji sits beside its name in the button, instead of above it and spilling out.
- One Escape closes the image viewer from its Close button, as from anywhere else in it, in posts and in chats.
- Changing your password with a confirmation that doesn't match now says so when you press Change password, and moves focus to the confirmation. The message used to appear as you pressed the button and push it away, so the press missed.
- Posting on Home before choosing a group says so on the "Post in" picker and moves focus there, instead of leaving it on Post with a separate message.
- Admin › People gives names more room where every column is at its narrowest (1024–1280px), and its column headings show whole. Admin › Groups keeps a Sample badge beside names like "Board games" instead of under them.
- After sample data is added, the Everyone group shows when its latest post was written, not "No posts yet".
- Smaller things: the Deployment CPU chart's axis no longer reads "0%" three times; Admin › Organisation has one highlighted button; "Page not found" uses a typographic apostrophe; short confirmations such as "Posted in Design" and "Password changed" end without a full stop; links to other sites no longer put invalid markup in posts.

## [0.0.78] - 2027-01-02

Beacon has had its 3,000-person load test, and two slow spots it found are fixed (Hadar).

### Added
- A load test for developers and operators, `beacon-devtools`' `load` tool: the morning rush, a steady day, an announcement to everyone and a 2,000-member group, against the 3,000-person sample organisation on a scratch database, reporting every endpoint's latencies, errors, realtime delivery and what the server and PostgreSQL did. How to run it and the first results are in `docs/ops/load-test.md`.

### Fixed
- Opening a post's comments no longer reads every comment in the organisation: comment lists and counts use indexes again (migration 0037). Over 11,000 comments a page took 18 ms and would have grown with every comment written; now it takes well under a millisecond.
- A client's requests sent together with a session last used over a minute ago no longer wait on each other to refresh it.

## [0.0.77] - 2027-01-02

Chat messages on the server can get reactions, quote the message they answer, and be edited or deleted by their authors (Bellatrix, part 4 of 9: reactions, replies, edit and delete (server)).

### Added
- Reactions, replies, editing and deleting chat messages on the server (not yet in the apps). The seven reactions posts use, one per person on each message, for the people in the conversation who can write in it, with who reacted. A message can quote the one it answers: someone added to the conversation after the quoted message sees only that it quotes an earlier message, with nothing about it, not even who wrote it. Authors can edit their own messages for 24 hours ("Edited"; the earlier text isn't kept) and delete them at any time, which erases their text, quote, reactions and attachments for everyone and leaves "This message was deleted" in their place. Nobody else can edit or delete someone's message: not a group conversation's admins, nor the organisation's owners and admins. Nobody is notified, and none of it goes in the audit log.
- A reported chat message edited since its last report gets a snapshot of its own, marked edited, so moderators see what each report was about.
- Sample data: chats have reactions and the odd reply, and the owner's group has an edited message, a deleted one and a reply. Removing sample data takes sample people's reactions and their messages in chats that stay; real replies to those keep their text and lose the quote.
- The API: `PATCH` and `DELETE /api/v1/conversations/{id}/messages/{messageId}`, `PUT` and `DELETE …/messages/{messageId}/reaction`, `GET …/messages/{messageId}/reactions`; `SendMessageRequest.replyToId`; `ConversationMessage.replyTo`, `reactions` and `editedAt`. Realtime: `message.updated` and `message.reactions.changed` for everyone in the conversation whose history includes the message, and `message.own_reaction.changed`, which shows your reaction on your other devices. Edits and deletions share the limit on editing (30 a minute); reactions share posts' (120 a minute).

## [0.0.76] - 2027-01-02

Groups say who can see them: secret and closed groups' descriptions now include the organisation's owners and admins (Peacock, part 1 of 4).

### Changed
- Group privacy descriptions say that your organisation's owners and admins, as well as a group's members, can read a closed group's posts, and find a secret group, see who's in it and read its posts. They show when creating a group, changing its privacy, on its About tab and in the composer's "who can see this post" line, on the web and in the mobile app. Where a group's posts are refused, the heading now says "You need to be a member to see posts in Board" (mobile: "…to read these posts", and "…to read this post" on a single post) instead of "Only members can…". Owners and admins start seeing these groups in a later release; until then nothing else changes.

## [0.0.75] - 2027-01-02

Filter the People directory by department and by location, on the web and in the mobile app (Canopus, part 2).

### Added
- Filter the People directory by department and by location, alone or together and with a search, on the web and in the mobile app. Each filter lists its choices with how many people have each, narrowed by the other filter, so no choice leads to an empty list. The filters in use show beside the search and clear in one go, and on the web they stay in the address, so a filtered list can be shared.
- A profile's department and location open the directory filtered by them.
- Choosing a department keeps the departments on offer while its locations load, and the other way round; in the mobile app, a filter says "Loading choices…" meanwhile. If the choices can't be loaded, both filters still work, offering everyone and the value in use, beside Try again. On the web, a search that finds nobody within the filters says so ("No one in Engines matches “zzz”"), and a filter typed into the address is spelt as its picker spells it.

## [0.0.74] - 2027-01-02

On the web, feeds show posts in one wide column again, without the side column beside them (Hadar).

### Changed
- Home, saved posts and hashtags show posts in one centred column up to 800px wide, with nothing beside them: announcements waiting for you stay pinned at the top of Home, and your groups and chats are in the Groups and Chat tabs. What's new uses the same column.
- Lines of text can be a little longer, up to about 80 characters.
- A group's posts, a post, a profile and a moderation case keep their side column from 1280px, narrower (a quarter of the page, at least 320px) and with its panels one above the other, never side by side. The posts or details beside it are up to 800px wide, like the feeds, and line up with the page's header.

## [0.0.73] - 2027-01-02

Removing sample data right after adding it no longer sometimes takes minutes, editing or pinning a post answers with faces that match its counts, and the pages of invite and reset links keep their address out of `Referer`.

### Fixed
- Removing sample data straight after adding it no longer sometimes takes minutes: adding brings the database's statistics up to date for what it added (under half a second at 3,000 people), and removing no longer depends on them.
- The post that editing, pinning or unpinning answers with has its reaction and "Seen by" counts and faces read at one moment too, as everywhere else since 0.0.69.

### Security
- The pages of invite and password reset links send `Referrer-Policy: no-referrer`, so the requests they make (scripts, fonts, API calls) no longer carry the link, token and all, in `Referer`, where a reverse proxy's access log would record it. Every other page keeps `strict-origin-when-cross-origin`.

## [0.0.72] - 2027-01-02

Add people to a group chat in the mobile app, and choose whether they can read its history (Bellatrix, part 9 of 9).

### Added
- Group chat admins can add people in the app, with "Add people" in the conversation's menu: find them in the directory (people already in the chat aren't offered), then, once the chat has messages, choose "Only new messages", the default, or "Share the chat's history", which lets them read earlier messages too, as far back as you can, and tap Add. A toast says how many people were added, and how many of those chosen were already in it. A group chat can have up to 250 people: once it's full, Add people says so.
- People shows who added each person and what they chose, such as "Added by Ada Lovelace · Chat history shared" or "Added by you · New messages only", and keeps up as people are added, removed or made admins, without pulling to refresh.
- Someone added with only new messages sees "You can read messages sent since you joined" above the chat's oldest message, or under "No messages yet" while there are none.

## [0.0.71] - 2027-01-02

Add people to a group chat on the web, and choose whether they can read its history (Bellatrix, part 8 of 9).

### Added
- Group chat admins can add people on the web, with "Add people…" in the conversation's More actions: find them in the directory (people already in the chat aren't offered), then, once the chat has messages, choose "Only new messages", the default, or "Share the chat's history", which lets them read earlier messages too, as far back as you can. A toast says how many people were added, and how many of those chosen were already in it. A group chat can have up to 250 people: once it's full, Add people stays in the menu, turned off, saying so.
- People shows who added each person and what they chose, such as "Added by Ada Lovelace · Chat history shared" or "Added by you · New messages only".
- Someone added with only new messages sees "You can read messages sent since you joined" above the chat's oldest message.

## [0.0.70] - 2027-01-02

People added to a group chat can be given its history, on the server (Bellatrix, part 7 of 9: sharing a group chat's history (server)); nothing shows until the apps are updated.

### Added
- Sharing a group chat's history on the server (not yet in the apps): an admin adding people to a group chat can share the chat's history with them, as far back as the admin can read, or give them only new messages, as before and still the default. Shared messages arrive already read, deleted and removed ones stay deleted, their images and files open as for everyone else, and nothing from before is sent to the newcomers live or notified: they scroll back to it. Someone added back after leaving gets the same choice. Everyone in the chat can see who added each person and which was chosen, and it can't be changed afterwards.
- The API: `shareHistory` on adding people to a conversation (left out, only new messages); `history` (`from_start`, `shared` or `since_joining`) and `addedBy` on each person in a conversation; `viewer.history` for the caller's own. A conversation shared with someone comes to the top of their list when they're added: `lastActivityAt` is the later of the last message they can see and when they joined.

## [0.0.69] - 2027-01-02

A post's reaction count and faces always agree, and removing sample data is faster.

### Fixed
- A post's reaction and "Seen by" counts and the faces beside them are read at the same moment, in feeds, single posts, Saved and live updates, so a reaction arriving mid-answer can no longer show, say, one reaction with two faces.

### Changed
- Removing sample data takes about 2 seconds for 3,000 people instead of about 5 (new database indexes, added by an automatic migration on upgrade).

## [0.0.68] - 2027-01-02

People can change their password, owners and admins can give someone who forgot theirs a link to set a new one, and a session no longer lasts forever (Hadar, passwords).

### Added
- Change your password in Settings › Security on the web, or Signed-in devices › Change password in the mobile app, with your current password. Every other device you're signed in on is signed out (and says "Your password was changed. Sign in again."), this one stays signed in, and any reset link issued for you, or by you, stops working (so does "Sign out other devices"). The new password follows the same rules as at setup, and can't be your current one. Wrong current passwords are limited, as sign-ins are: 10 in 15 minutes per device, 50 per person from devices that got it wrong, and 10 a minute per address, so guessing from someone else's device can't stop you changing yours.
- Owners and admins can create a password reset link from Admin › People (a person's menu › Create password reset link…): owners for anyone, admins for members, nobody for themselves, and only for people who are active. Beacon doesn't send email yet, so the link is shown once, to copy and send. It works once, for 24 hours, and a new one replaces the last. The same menu shows when a link is waiting to be used and can revoke it. It stops working if whoever created it is deactivated, changes their password or no longer could create it. Opening it shows whose account it is; setting a new password with it signs that person out everywhere and signs them in on that device. The audit log records who created a link for whom, and when it was used, never the link.
- "Forgot your password?" on the sign-in page and in the mobile app explains there's no email yet: ask an admin for a reset link.
- The API: `POST /me/password`, `POST` and `DELETE /admin/people/{id}/password-reset`, `passwordResetExpiresAt` on people in the admin console, and the public `GET /password-resets/{token}/preview` and `POST /password-resets/{token}/complete`; the error codes `password_changed` (a `401` for a session a password change or reset ended) and `reset_link_invalid`; the audit actions `user.password_changed`, `user.password_reset_link_created`, `user.password_reset_link_revoked` and `user.password_reset` (and `resetLinksRevoked` on `user.role_changed` and `user.deactivated`). Older versions of the mobile app treat `password_changed` as a sign-out, as they should.

### Changed
- **Sessions now end 90 days (web) or 180 days (mobile app) after signing in, however much they're used.** They still end sooner after 30 (web) or 90 (mobile) days without use. This counts from when each existing session began, so **anyone signed in for longer than that is signed out when this version is deployed** and signs in again once.
- A sign-in that checked the old password while the password was being changed or reset no longer leaves a session behind.
- Behind a reverse proxy, don't log the paths of invite and reset links (`/invite/`, `/reset/` and their API paths): they carry the link's secret. `docs/ops/nas.md` has an nginx example.

## [0.0.67] - 2027-01-02

On the web, pages use the whole width beside the navigation, with side columns, card grids and full-width tables, while text keeps a comfortable line length (Hadar).

### Changed
- On screens 1024px and wider, pages use the space beside the navigation instead of stopping at a fixed width.
- Home, saved posts and hashtags show announcements, your groups and your latest chats beside the feed from 1280px.
- Groups and people show as card grids from 1024px.
- Group pages, posts, profiles and moderation cases get a second column from 1280px: a group's About and members, a post's group, a person's reporting line, a case's decision and reports.
- Chat shows your conversations beside the open one from 1280px.
- Admin and moderation tables use the full width, with more room for names, emails and what happened, and scroll within themselves when the window is narrow.
- Settings and admin forms keep a form's width, and text keeps a comfortable line length everywhere, notification excerpts included.

### Fixed
- Admin › People no longer leaves a large empty space under the last row, and emails no longer break mid-word.
- Admin and moderation tables no longer run into the page's edge at 1024px.
- The audit log's filters line up.

## [0.0.66] - 2027-01-02

Send photos and files in chat on the web (Bellatrix, part 2 of 9).

### Added
- Attach up to 10 photos and files to a chat message on the web, with Attach or by dropping or pasting them into the message box, each uploading as you add it; Send waits for them, and a message can be only attachments. Images can have a description, as in posts.
- Chat messages show their images in a grid that opens the image viewer, and their files as rows to download, above the message's text.
- A message with no text reads as what it carries: "Photo", "2 files" or "3 attachments" when the thread announces it, and "Attachment" or "3 attachments" in the conversation list.

## [0.0.65] - 2027-01-02

Send photos and files in chat in the mobile app (Bellatrix, part 3 of 9).

### Added
- Attach up to 10 photos and files to a chat message in the app, with "Add photos or files" (the photo library, the camera or a document), each uploading as you add it; Send waits for them, and a message can be only attachments. Images can have a description, as in posts.
- Chat messages show their images in a grid that opens the image viewer, and their files as rows that download and open the share sheet. Chat images are kept in memory only, never saved on the device.
- A message with no text reads as what it carries: "Photo", "2 files" or "3 attachments" in the thread, and "Attachment" or "3 attachments" in the conversation list.

## [0.0.64] - 2027-01-02

Sample data's made-up people have faces now: two thirds of them get a placeholder profile photo, so the directory, posts and chats look like a real organisation's (Canopus).

### Added
- Sample data gives two thirds of its sample people a profile photo, one of 40 placeholder photos that come with Beacon: people, animals, plants, food and places. They're from Lorem Picsum, which serves photos from Unsplash under the Unsplash Licence; each photographer is credited in Beacon's source code. A photo of a woman or of a man only goes to someone whose first name fits. They're real profile photos, shown and served like anyone's, and removing sample data removes them too, files and all. Nothing is fetched from the internet while Beacon runs: the photos are part of it. Adding 3,000 sample people takes a few seconds longer.

### Changed
- Current deployment says what "Media stored" is: the photos' and files' sizes added up, which isn't the disk they take, since a file stored once for several people (as sample people's photos are) counts for each.

## [0.0.63] - 2027-01-02

Directory filters on the server: the People directory can be filtered by department and by location, and the server lists the departments and locations to choose from. Nothing shows them yet (Canopus, slice 2: directory filters (server)).

### Added
- The People directory filters by one department and one location, alone or together and with a search, matching whatever their case; deactivated people are never listed. The API: `GET /api/v1/users?department=&location=` (with `q`, `cursor` and `limit` as before; a cursor works only with the filters it came from).
- The choices for those filters: the departments of people in the location chosen and the locations of people in the department chosen, each with how many people it has, spellings that differ only in case counted as one, in name order (at most 500 each). The API: `GET /api/v1/users/facets?department=&location=`. Filtered lists and the choices count against the same limit as directory searches (300 a minute). Nothing in the web or mobile app uses them yet.

## [0.0.62] - 2027-01-02

Images can go anywhere in a post: on the web, writers put them between paragraphs, where the text talks about them, and everyone sees them there, on the web and in the app (Mirfak).

### Added
- Put images in a post's text on the web: "Insert image" in the composer's toolbar, or pasting or dropping an image into the text, uploads it as before and puts it on a line of its own where the cursor is. Each image in the text has "Add alt text" ("Describe the image for people who can't see it", up to 300 characters) and Remove; Delete or Backspace removes it too. Images you don't put in the text, and files, stay below the post as before.
- Readers see those images where the writer put them, at their large size, on the web and in the app. Tapping or clicking one opens the image viewer, which goes through the post's images in the order they appear: those in the text, then those below it. Screen readers read each by its description, or as "Image" when it has none.
- Search finds posts by what their images' descriptions say, whether the image is in the text or below it.
- A report shows an image from the reported post's text as a placeholder with its description ("Image: …"); reports never show the image itself.
- The API: a post's body places one of the post's own image attachments with a line of its own, `![alt text](attachment:<id>)` (an image block in Beacon Markdown). `@beacon/core` reads it as an `image` block, lists them in `images`, and writes one with `serializeImage`.

### Changed
- The server refuses (`validation_failed`) a post whose text places anything but its own images, a file, or the same image twice, or describes one in more than 300 characters or with line breaks or invisible formatting; and an edit that removes an attachment its text still shows. Comments and chat messages can't place images.
- Older versions of the mobile app show images placed in a post's text below it, with the rest, and their description as a line of text where the image is, until they're updated.
- Names, titles and image descriptions count the Arabic letter mark (U+061C) as invisible formatting, as they do the left-to-right and right-to-left marks.

## [0.0.61] - 2027-01-02

Chat messages on the server can carry images and files, which only the people in the conversation who can see the message can open (Bellatrix, part 1 of 9: chat attachments (server)).

### Added
- Chat attachments on the server (not yet in the apps): a message can carry up to 10 images and files, uploaded as for posts (images are cleaned in the sandboxed image worker, with their location removed), with a description on each image, and no text at all if you like. They can't be changed once sent. Only the people in the conversation whose history includes the message can open them: not someone added afterwards, not the organisation's owners and admins, not moderators, and not even the person who sent them once they've left. They stop loading the moment their message is removed or you leave the conversation, even from the browser's cache, and the files of messages that go (a conversation everyone has left, say) are deleted within the hour.
- A reported chat message's snapshot lists what its attachments were (names, types, sizes and descriptions), never the files, as for posts.
- The API: `SendMessageRequest.attachments`, `ConversationMessage.attachments` (in `message.created` too) and `ConversationMessagePreview.attachmentCount`; `GET /media/{id}/{variant}` serves chat attachments `Cache-Control: private, no-cache`, so every display checks they may still be read, and uploads not attached yet too, since an attachment keeps its upload's address. Retrying a send with the same `Idempotency-Key` compares the attachments' descriptions as well.

## [0.0.60] - 2027-01-02

Posts show the faces of the last people to react, and of the last people to see them for those who may see who (Canopus, part 5).

### Added
- A post's reactions show the faces of the last three people to react, between the emoji and the count, on the web and in the app. They update live as people react.
- "Seen by" shows the faces of the last three people to see the post, for the readers who may open the list (the author, and the group's admins and moderators), and updates as more people see it.
- The API: a post's `reactions` carry `recent`, its last three reactors, newest first, and a post carries `recentlySeenBy` (empty for readers who may not see who); `PUT` and `DELETE /api/v1/posts/{id}/reaction` answer with them, and `reactions.changed` carries `recent` for posts.

## [0.0.59] - 2027-01-02

Owners and admins can see the current deployment: what's running, what the server uses and stores, and how that has changed over the last hour to the last 90 days (Nunki).

### Added
- Admin › Deployment, "Current deployment": the version and commit, when it was deployed and how long it's been running; memory and CPU against their limits, threads and connections; the database's size, the media stored and the space left on the media volume; and how many people, groups, posts and chat messages there are. Figures a server can't read say "Not available here".
- Charts of memory, CPU, database size, media stored, free space and realtime connections over 1 hour, 24 hours, 7, 30 or 90 days, each readable with the keyboard and summed up in words, with a table of every point as the alternative. The page refreshes every 30 seconds while it's open and visible.
- A "Current deployment" link in the page footer, beside the version, for owners and admins.
- The server measures itself once a minute, keeping minutes for 48 hours and hourly figures for 90 days, one server at a time.
- The API: `GET /api/v1/admin/deployment?range=` (owners and admins; 30 a minute).

## [0.0.58] - 2027-01-02

Profile photos: add, change or remove yours from Edit profile on the web or in the mobile app, and it shows wherever your initials did; group chats show their members' faces (Canopus, part 4).

### Added
- Profile photos: add, change or remove yours from Edit profile on the web (upload or drop a JPEG, PNG, GIF or WebP, at least 128 pixels square, up to 20 MB; it's cropped to a square from the centre) or in the mobile app (choose one and crop it to a square), and it shows wherever your initials did: posts, comments, people lists, the directory and profiles, the org chart, notifications, chat and your account button. Until a photo has loaded, and if it can't be, your initials show as before. Owners and admins can remove someone's photo from their profile on the web; it's recorded in the audit log.
- Group chats show up to three of their members' faces, overlapping, with "+N" for the rest, in the chat list and at the top of the conversation, on the web and in the app, instead of one circle with the group's initials. Conversations with one person show theirs, now at the top of the conversation in the app too.

### Changed
- Your profile's loading placeholder no longer keeps a place for Saved posts, which moved to the account menu.

## [0.0.57] - 2027-01-02

The list of reports and a report's page read better: the right typeface throughout, and shorter rows (Eltanin).

### Fixed
- The people who reported something show in the right typeface on a report's page, and long excerpts in the list of reports stop after two lines (the whole excerpt shows when you point at it, and on the report's page).

## [0.0.56] - 2027-01-02

Profile photos on the server: people set, replace and remove their own photo, cleaned of metadata and cropped to a square, and owners and admins can remove one, which is recorded in the audit log. Nothing shows them yet (Canopus, slice 3).

### Added
- Profile photos, server side. A person makes one of their uploads (JPEG, PNG, GIF or WebP, at least 128 pixels on each side, its long side at most 12 times its short side) their photo; Beacon's sandboxed image worker remakes it as two square JPEGs cropped from the centre, 512 and 128 pixels (smaller images aren't scaled up), laid over white, with nothing kept of the file but its pixels and colour profile: no location, camera or dates. Every person in the API now carries `photo`, and a current photo is served to anyone signed in; a replaced or removed photo stops being served at once, and its files go 30 days later, as do those of the upload it was made from. At most 10 new photos an hour. New API: `PUT` and `DELETE /users/me/photo`, and `DELETE /users/{id}/photo` for owners and admins, recorded in the audit log ("Removed someone's photo"); with your own ID, it removes your own photo, as `DELETE /users/me/photo` does.

### Changed
- The upload a new organisation logo is made from is no longer deleted straight away: it stops being served at once, and goes, files and all, with the clean-up 30 days later, so no file is left behind without its record.

## [0.0.55] - 2027-01-02

Reports sit under Admin for owners and admins (Eltanin).

### Changed
- Owners and admins find Reports under Admin only, with its count on Admin; group admins and moderators still have it in the navigation.

## [0.0.54] - 2027-01-02

Beacon's security baseline is checked and tightened: stricter browser headers, limits on every kind of change, harder-to-guess passwords and, over HTTPS, a session cookie no other page can touch (Hadar, security baseline).

### Security
- Every response now tells browsers to turn off features Beacon never uses (camera, microphone, location, payments and devices such as USB), not to let other sites' windows reach Beacon's or embed its responses. Over HTTPS (`BEACON_PUBLIC_URL` is https, or a trusted proxy says so) it can also tell browsers to use HTTPS only, for as many seconds as the new `BEACON_HSTS_MAX_AGE` says; that's off by default, because browsers then upgrade every port of the host name, so turn it on only when Beacon has a host name of its own, starting with 300. API responses get a content security policy of their own that lets them load and run nothing, should one ever be opened as a page.
- Every kind of change now has a limit per person, far above what anyone does by hand, so nobody can flood a group, its admins or the audit log: editing, archiving and unarchiving groups, editing your comments and deleting your own comments and posts, pinning and unpinning, closing polls, ending and unpublishing announcements, and editing your profile and preferences share the limit posts and conversations already had (30 a minute); joining, leaving and asking to join groups, deciding requests and adding, removing and changing members have a new one (60 a minute); marking the feed seen shares marking notifications read (120 a minute); and searching the People directory shares typeahead's (300 a minute). Deleting someone else's post or comment counts as moderation, with deciding reports (60 a minute). Opening an invite link is limited to 30 a minute per address. A request that changes nothing doesn't count (saving the same profile or theme, marking a post seen that was seen already, ending an announcement that has ended, cancelling a request that isn't there), and a request that isn't allowed or has a mistake in it is answered as before, whatever the limit. Each of these endpoints now documents its `429 rate_limited` answer.
- When Beacon is reached over HTTPS, the web session cookie is now `__Host-beacon_session`: browsers take a cookie with that name only from a secure page of Beacon's own host, so no other site of the organisation's domain, and no page sent over plain HTTP, can plant one that signs you in as someone else. Only that name counts over HTTPS, so people signed in on the web over HTTPS sign in once more after this update, and the old cookie is cleared the first time it's sent. Over plain HTTP (a server only reached on the office network) the cookie keeps its old name. Signing out clears both.
- New passwords (at setup and when accepting an invite) must be harder to guess. Besides the common passwords and your email address refused already, Beacon now refuses a common word dressed up with digits, symbols or look-alike characters (`Password2027!`, `Welcome12345`, `P@ssw0rd!!!!`, `Summer2027!!`), your own name or your email address's name with digits around it, your organisation's name, keyboard walks (`qwertyuiopas`), runs (`abcdefghijkl`, `234567890123`) and short repeated blocks (`abcabcabcabc`). Longer phrases that merely contain such words are fine ("summer in the alps 2027"). Everything is checked on the server, with no outside service, and the setup and invite pages now say which rule a refused password broke ("Choose a password that isn't based on your name…") instead of a general hint; the hint under the field mentions names and the organisation too. Existing passwords keep working.
- Before each release, `scripts/security/audit-deps.sh` checks every dependency against npm's and RustSec's lists of known vulnerabilities; the release notes in `scripts/release.sh` and the README say to run it first.

## [0.0.53] - 2027-01-02

Saved posts open from the account menu only, not from a button on your own profile.

### Changed
- Your own profile no longer has a Saved posts button beside Edit profile: Saved is in the account menu at the top right, as before, and on the Me page on narrow screens.

## [0.0.52] - 2027-01-02

The mobile app is built with patched versions of three libraries that had known flaws (Hadar, security baseline).

### Security
- The mobile app is built with patched versions of three libraries with known flaws, most of them ways to make a library slow down or run out of stack: two that react-native-svg relies on to read CSS, and the file pattern matcher Expo uses to fingerprint builds. None of them was ever in the app people install, so nothing people post could reach them: Beacon doesn't use react-native-svg's CSS support, and the matcher runs only while the app is built.

## [0.0.51] - 2027-01-02

The post editor makes headings from its toolbar, on the web and in the mobile app, and the app's editor makes numbered lists too (Miaplacidus).

### Added
- The post editor's toolbar has a Text style picker: Paragraph, Heading 1, Heading 2 or Heading 3, for the line the cursor is on or every line selected. It shows the style where the cursor is. Typing `# `, `## ` or `### ` at the start of a line still works.
- The mobile app's post editor has the same Text style button, which opens a menu of the four styles with the current one ticked, and a Numbered list button beside Bulleted list. A numbered list carries on from a numbered line just above it. Choosing a list or a heading for a line that's already another kind of list item or heading switches it over, as on the web; pressing a list button again takes the list away.

## [0.0.50] - 2027-01-02

People who report something hear what came of it, authors hear when a moderator removes their post, comment or message, and a removed comment stays in its thread as "Removed by a moderator" with its replies (Eltanin, part 3 of 3).

### Added
- Everyone who reported something is told once it's been reviewed: "Your report was reviewed: the post was removed" (or the comment, or the message), "Your report was reviewed: the post is no longer there" when it had gone before the decision, or "Your report was reviewed: no action was needed". It never says who decided, who else reported it, or the moderator's note. When nothing was done and they can still see what they reported, it opens it; otherwise it opens nothing, and it shows no text from a group they've left.
- Authors are told when a moderator removes something they wrote: "A moderator removed your post in Design" (or "your comment"; "your message in a chat"; "in a group" once they can't see the group). It doesn't say who reported it, who removed it, or why. Nobody is told about content they'd deleted already.
- A comment a moderator removed stays in its place in the thread, saying "Removed by a moderator" with who wrote it and when, with nothing to react to or reply to. The replies under it stay, and can still be read, reacted to, edited and reported; its thread takes no new replies. It updates as it happens on the web and in the mobile app.
- The API: notifications can name nobody (`actor` and `group` may be `null`) and gain `moderation` (what was reported, what was decided, and `contentGone`), with the kinds `report_resolved` and `content_removed`; comments gain `removedByModerator`, and `comment.deleted` says `removedByModerator` too. Older versions of the mobile app leave these two notifications out of their list until they're updated.

### Changed
- A moderator removing a comment no longer takes its replies away: they stay under its tombstone, and still count among the post's comments. A comment deleted by its author still goes with its replies, as before.
- This applies to comments moderators removed before this version too (since 0.0.42): on upgrade, each becomes a tombstone, so its replies come back into the thread and the post's comment count, and unread notifications about those replies show again. Unread counts can go up once because of this.

## [0.0.49] - 2027-01-02

Anyone can report a post or a comment to the moderators, on the web and in the app, and the people who moderate review reports on the web under Reports (Eltanin, part 2 of 3).

### Added
- Report a post or a comment someone else wrote: "Report…" in its menu on the web, or "Report post" and "Report comment" in the app, asks why (spam, harassment or bullying, hate, violence or threats, misinformation, or something else) and for any details you want to add, up to 500 characters. The moderators see your report and who sent it; its author never learns it was you. Reporting the same thing again while your report is still open just says you've already reported it.
- Reports, on the web, for the people who moderate: organisation owners and admins see every report, and a group's admins and moderators see the reports about its posts and comments. "Reports" in the navigation (from the Me page on phones, and as a tab in Admin) shows how many are open. It lists them oldest first, with what was reported, where, why and how many times, and keeps the ones already decided under Resolved. A report shows what was reported exactly as it was then (and earlier versions if it was edited after), who reported it and why, and what has become of it since. Moderators dismiss it, or remove the post, comment or message for everyone, with an optional note that moderators and admins can read, in the audit log too. A report about a chat message shows that one message and nothing else of the conversation.
- A post a moderator removed says "Removed by a moderator" when you open it, on the web and in the app, instead of an error.

## [0.0.48] - 2027-01-02

Admin › Organisation: owners and admins rename the organisation and give it a logo, which the header, the sign-in screens and browser tabs then show (Fomalhaut, part 3 of 3).

### Added
- Admin › Organisation, a new tab for owners and admins: change the organisation's name (checked as setup checks it), and give it a logo by dragging an image in or choosing one (PNG, JPEG, GIF or WebP, at least 96 pixels on its longest side; SVG isn't accepted). Beacon remakes the logo as two transparent squares, 96 and 192 pixels, in its sandboxed image worker, fitting a wide logo into the square with space above and below rather than squeezing or cropping it. The page previews both sizes on a light and a dark background, and Remove logo brings back Beacon's wordmark. Renaming, setting and removing the logo are recorded in the audit log ("Updated the organisation"), at most 20 changes a minute.
- `GET /setup` gains `orgLogo`, and the logo's squares are served without signing in, so the sign-in screen can show them, but only while they're the logo: a replaced or removed logo stops being served at once. New API: `PATCH /admin/organisation`, `PUT` and `DELETE /admin/organisation/logo`, `GET /organisation/logo/{id}/{size}`.
- The header and the sign-in, setup and invite screens show your organisation's logo and name once it has a logo, and browser tabs say "Home · Your organisation" instead of "Home · Beacon".

### Fixed
- One-line fields (people's names, job titles and the like, group and chat names, announcement titles, the organisation's name) refuse the Unicode line and paragraph separators, as they already refused line breaks.

## [0.0.47] - 2027-01-02

Owners and admins make a group required, for everyone or for the people they choose, and the people it's required for stay in it (Gacrux).

### Added
- Admin › Groups: **Make required…** in a group's actions makes it required for everyone in the organisation, and everyone who joins later, or for up to 500 people chosen by name. The dialog says how many people that adds before anything changes. Everyone it's required for who isn't in the group is added as a member at once, in secret groups too (being added shows them the group). The company group, archived groups and deleted groups can't be required. On a staging server, a sample group is required only of sample people, and a real group only of real people.
- People a group is required for can't leave it, and its admins and moderators can't remove them, until an owner or admin stops requiring it. Their roles in the group can still change. On the group page, Leave says why it isn't available, and the group's admins and moderators see who is required in its member list, with Remove unavailable for them. A required group can't be archived until it's no longer required.
- New people join the groups required of them when they accept their invite (people imported from a file too), and reactivated people rejoin theirs.
- Everyone added to a required group is told: "Ana Lima added you to the required group Design", naming whoever made it required, which opens the group, on the web and in the mobile app. That's whether they were added when it was made required or joined later. People who were in the group already aren't told.
- A required group can still be deleted: it stays required while it's deleted, nobody joins it meanwhile, and restoring it adds whoever joined the organisation in between (and tells them).
- **Edit requirement…** and **Stop requiring…** never remove anyone: people taken off the list, or left when a group stops being required, stay in it and can leave if they want. The list gets a "Required" filter and badges ("Required", "Required for 12 people"); a secret group you're not in shows only that it's required.
- The audit log records "Made a group required", "Changed who a group is required for" and "Stopped requiring a group", with how many people were added in one entry rather than one per person, and "Added to a required group" for each person added when they become active or when a required group is restored. Changes share the groups console's limit of 60 a minute. In the app, a refused leave or removal says the group is required. New API: `GET`, `PUT` and `DELETE /admin/groups/{id}/requirement` and `POST /admin/groups/{id}/requirement/preview`; `viewer.isRequired` on a group, `isRequired` on members, and the `required_group` error.

## [0.0.46] - 2027-01-02

Small things you press are easier to hit, group, post and profile pages jump less as they load, and the mobile app's short messages stay in sight above the chat box and over the new post screen (Hadar, polish).

### Fixed
- In the mobile app, the short messages at the bottom of the screen, such as "Post deleted." or a failure with "Try again", no longer cover the box where you write in a conversation: they sit above it, and above the keyboard while you type, as they already did above a post's comment bar. On iPhone and iPad they now show over the new post screen too, which used to hide them until you left it: a failure that was still showing when you opened it, for example, stays in sight until you close it. Screen readers still hear each message once, and its button can still be reached at the end of the screen.
- Small things you press are easier to hit, with nothing moving on screen: the reactions under a post or a comment, a post's time, an announcement's title, and the notifications bell and your account button in the header. Each can now be pressed anywhere in an area at least 24 pixels square, and on touch screens the reactions under a post, the title, the bell and the account button take a fingertip-sized 44 pixels. A post's time stays at 24 pixels, as a larger area would catch taps meant for the author's name just above it, and the reactions under a comment at 40, so they don't reach the Reply button beside them.
- Group, post and profile pages keep room for their buttons while they load, so they jump less when they arrive: each post's menu, Like and Comment, the post page's "More from" button, and Message on someone's profile, or Edit profile and Saved posts on your own. A group's Join or Ask to join button isn't drawn ahead, as which one you get depends on whether you're in the group.

## [0.0.45] - 2027-01-02

Admin › Groups: owners and admins delete groups nobody needs, after typing the group's name, and restore them if they change their mind; and someone made a group's admin is now told (Fomalhaut, part 2 of 3).

### Added
- Owners and admins delete a group from Admin › Groups, after typing its name to confirm (spaces around it and capital letters don't matter), whatever the group holds. Deleting hides the group from everyone, everywhere in Beacon, its own admins and members included: its page, posts, comments and attachments, search results, hashtags, saved posts and notifications about it all go, and its members' apps drop it at once. Nothing in it is removed, so it can be restored: the State filter's new "Deleted" choice lists deleted groups with when and by whom, and Restore brings a group back exactly as it was (its members and their roles, posts, saves, requests to join, and archived if it was archived). For now deleted groups stay restorable until someone restores them; removing them for good after 30 days comes with retention, later. Secret groups you aren't in and the company group can't be deleted. Any owner or admin can restore any deleted group, a secret group they aren't in included (it stays hidden from them), so a secret group can't be stranded when whoever deleted it is demoted or leaves. Deleting and restoring are recorded in the audit log ("Deleted a group", "Restored a group"), which keeps a deleted group's entries, names it as "(deleted group)" and doesn't link to it, and they share the limit of 60 changes a minute with the page's other actions. New API: `POST /admin/groups/{id}/delete` and `POST /admin/groups/{id}/restore`.
- Moderation and deleted groups: owners and admins keep the cases about a deleted group's posts and comments, which say the group was deleted (and which one, if they could see it), and can still decide them. The group's own admins and moderators lose those cases while it's deleted and get them back when it's restored, with anything decided meanwhile: content removed while the group was deleted stays removed. The group's posts can't be reported while it's deleted, and a removed post there answers like any other post that doesn't exist.
- Someone appointed as a group's admin from Admin › Groups is told: "Ana Lima made you an admin of Design", which opens the group, on the web and in the mobile app. Nobody is told about appointing themselves.

## [0.0.44] - 2027-01-02

Notification and chat previews keep their lines apart.

### Fixed
- The preview text of notifications and of conversations in the chat list is easier to read. Headings, paragraphs, list items and separate lines no longer run together: a dot ("·") now sits between them, unless punctuation such as a full stop or a colon already ends the line, as in announcement banners. A conversation's preview looks like this as soon as a new message arrives, on the web and in the mobile app, not only after the list reloads.

## [0.0.43] - 2027-01-02

Chat messages a moderator removes show as removed on the web and in the app, the moment it happens (Eltanin, in chat).

### Changed
- A chat message removed by a moderator now shows "Removed by a moderator" in its place, on the web and in the app, the moment it's removed: with its author and time, in a dashed outline instead of a bubble, and read out that way by screen readers. When it was a conversation's last message, the chat list says "Removed by a moderator" in its place too, without the author's name, and screen readers hear it after the time. A removed message you hadn't read no longer counts as unread, in the conversation or on the Chat tab's badge.

## [0.0.42] - 2027-01-02

Reporting and moderation arrive on the server (Eltanin, part 1 of 2): people can report posts, comments and chat messages, and moderators can review and act on the reports, ready for the web and mobile apps.

### Added
- Reporting on the server (not yet in the apps): anyone can report a post, a comment or a chat message they can see and didn't write, choosing a reason (spam; harassment or bullying; hate; violence or threats; misinformation; something else) and adding a note of up to 500 characters if they like. What they reported is kept as it was at that moment, whatever its author does next, and a report made after an edit keeps the new version too. Reporting the same thing again while your report is open gives you back the report you made. Each person can make 20 new reports an hour.
- The moderation queue on the server: reports about the same thing gather in one case. Organisation owners and admins see every case, and a group's admins and moderators see the cases about posts and comments in their group; nobody sees a case about something they wrote, and the person who wrote it never learns who reported it. Cases about chat messages go to owners and admins only, who see that one message, with its author and the kind of conversation, and nothing else of the conversation; every time one is opened, it's recorded in the audit log. In a secret group they aren't in, owners and admins see that it's a secret group but not which. Open cases come oldest first, with how many reports each has and for which reasons, and each case says what became of the content since (edited, deleted, removed).
- Moderators can dismiss a case (no action) or remove the content for everyone, with an optional note, at most 60 decisions a minute. Removing works like deleting: a post or comment disappears from every feed, list and search, a removed post's address says "A moderator removed this post", and a removed chat message stays in its place as a tombstone: it no longer counts as unread, and when it was a conversation's last message, the conversation list's preview says it was removed rather than what it said. Each decision is recorded in the audit log under "Moderation", and a case can't be decided twice.
- A new realtime event, `message.deleted`, tells the people in a conversation who saw a chat message that it was deleted, when and whether a moderator removed it, so the apps can show its tombstone in place: for now, when a moderator removes it. Removed posts and comments send `post.deleted` and `comment.deleted`, as deletions do.
- `@beacon/core` has the reporting and moderation types, the reasons in words (with a line under each, ready for a radio group), where to send a report, whether to offer reporting, and the note rules.

## [0.0.41] - 2027-01-02

Import people from a spreadsheet: preview every row, then invite and update everyone at once (Enif, part 2 of 2).

### Added
- Admin › People › Import people: choose or drop a CSV file (up to 3,000 people and 1 MiB; a template is there to download) and see what importing it would do, row by row, before anything changes: who's new, who would be updated and how, who's unchanged, and each problem to fix, with its line in the file, such as a missing email address, a manager nobody has, or a reporting loop. Nothing is imported until every row can be.
- Importing invites everyone new, with the name, job title, department, location, manager and role the file gives (only owners import admins), and updates the job title, department, location and manager of people already in Beacon. People who have joined keep their own name and their role; deactivated people are left alone; blank cells change nothing. Importing the same file again changes nothing.
- The results download as a CSV file with each new person's invite link, shown once, as Beacon keeps only a fingerprint of each. Cells a spreadsheet would run as a formula are written as plain text.
- Each import is recorded in the audit log ("Imported people", with its counts), with every invite it sends and every profile it changes; imports are limited to 10 an hour. New API: `POST /admin/people/import/preview` and `POST /admin/people/import`.

### Changed
- Sending and revoking an invite now wait for any change to people in progress, such as an import, instead of running alongside it.
- In the audit log, "Updated their profile" now reads "Updated a profile", since an import updates other people's.

## [0.0.40] - 2027-01-02

Admin › Groups: owners and admins see every group, give groups nobody runs any more a new admin, archive groups and make them more private (Fomalhaut, part 1 of 3).

### Added
- Admin › Groups lists every group in the organisation by name: its privacy, whether it's active or archived, how many active members and admins it has, when its latest post was written and when it was created. Search by name, filter by privacy, by state and to groups without an admin (kept in the page's address, so a filtered list can be shared), and show more a page at a time.
- Groups nobody runs any more, because their only admin was deactivated, show "No admin", and the page says how many there are, with a button to show them. Owners and admins appoint one of a group's members as its admin, in any group they can see, to replace an admin who left or add another. The company group is left out: its admins are always the organisation's owners and admins.
- Secret groups stay private. A secret group you aren't in is listed as "Secret group you're not in", after the other groups, with when it was created, whether it's archived and how many admins it has, but not its name, how many members it has or when it was last posted in; searching never finds it. That's a little more than the audit log showed (an admin leaving a group isn't recorded there), so the page can find secret groups nobody runs. When such a group has no admin, you can still have one appointed: Beacon makes the member who has been in it longest an admin (a moderator first, if there is one), without showing you who's in it. The audit log then names who was appointed, as it names everyone given a role in a secret group, so this reveals one of its members to owners and admins: on purpose, since they must know who holds admin powers. Doing it again would mean deactivating that person first, which is recorded under your name.
- Changing a group's privacy from Admin follows the same rule as for the group's own admins: a group can always become more private, and less private only while it has no posts, since they were written for a smaller audience. Making a group secret cancels its pending requests to join, and if you aren't in it, you're told first that it will go out of your sight. Archiving and unarchiving ask first, as on the group's page.
- Appointing admins and changing privacy are recorded in the audit log ("Appointed a group admin"; a privacy change with what it was and what it became), and are limited to 60 a minute per owner or admin. When Beacon can't be reached, archiving and unarchiving offer "Try again" from their message. New API: `GET /admin/groups`, `POST /admin/groups/{id}/admins` and `PUT /admin/groups/{id}/privacy`.

### Fixed
- Archiving or unarchiving a group now goes by the person's role as it is when the change is made, not as their sign-in knew it when the request arrived: an organisation admin demoted or deactivated while the request waited can no longer archive someone else's group.
- Joining a closed group does the same: an organisation owner or admin demoted while their request waited now asks to join, as everyone else does, instead of joining straight away.

## [0.0.39] - 2027-01-02

In the app, the results of what you do show as a short message at the bottom, with Try again where it helps; and group chats show who's in them, on the web and in the app.

### Changed
- In the mobile app, what became of an action now shows as a short message at the bottom of the screen, in the same words as on the web, where it used to open a box you had to dismiss, or say nothing you could see. Confirmations, such as "Post deleted.", "Post pinned.", "You joined Marketing.", "Signed out of iPhone." or "Profile saved.", close themselves after 5 seconds; a failure stays until you close it, with "Try again" when Beacon couldn't be reached or ran into a problem, and no button when Beacon refused (a group already has 3 pinned posts, say), since trying again wouldn't change the answer. This covers pinning, deleting, saving, following and muting posts; reacting; copying, editing and deleting comments; links that won't open; joining, asking to join, cancelling a request, leaving, archiving and unarchiving a group; changing members' roles and removing members; approving and declining requests to join; marking all notifications as read; signing devices out; ending and unpublishing announcements and acknowledging them; starting a chat from a profile; and saving your profile, a group's settings, a new group, an announcement or a post, whose message shows once the post editor has closed. On a post's page the messages sit above the comment bar, and above the keyboard while you type. Signing out, or your session ending, clears them, so nothing is left for the next person. Questions that need an answer, such as "Delete this post?", are still asked in a box.
- In the chat list, on the web and in the mobile app, a group conversation now shows the avatars of two of its members, overlapping, with "+17" (or however many more there are) under them, in place of one grey circle with the group's initials. The count is of everyone in the group, not only the few people the list knows by name. The avatars take the same space as a one-to-one's, so names still line up down the list, and one-to-one conversations look as before. Screen readers skip the avatars, since the row already names the group; in the mobile app the row now also says how many people are in it ("Design team, 20 people, 3 unread").

## [0.0.38] - 2027-01-02

Admin › People: owners and admins see everyone, invite colleagues, change roles, and deactivate people who leave (Enif, part 1 of 2; CSV import comes next).

### Added
- Admin › People lists everyone in the organisation, whatever their status (active, invited or deactivated), by name: their email address, job title, department, role, status and when they last used Beacon. Search by name, email, job title or department, filter by status and role (kept in the page's address, so a filtered list can be shared), and show more a page at a time.
- Changing roles: owners and admins move people between member and admin, themselves included; only owners make someone an owner or change an owner's role. The organisation always keeps at least one owner, so the only owner is told how to hand on ownership: make someone else an owner first, then change their own role. An invite link carries its sender's authority: when an owner stops being one, the admin invite links they sent stop working.
- Deactivating someone who leaves signs them out on every device at once (web and mobile, live connections included) and stops them signing in. Their posts, comments and messages stay, under their name; they leave the directory, search, mentions, the chat pickers and the org chart, and people who reported to them keep them as manager (the org chart shows those people at the top). Invites they sent stop working, and group chats they were the last active admin of get a new one. Nobody can deactivate themselves, and only owners deactivate owners. Reactivating lets them sign in again with their existing password.
- Invited people are people now: inviting someone creates them, with the status Invited, and accepting the link turns them into an active account. Invites can carry a name, which the invite page suggests. From the list, an invited person can get a new link (their old one stops working; links are shown once, as Beacon keeps only a fingerprint of each) or have their invite revoked, which removes them. Inviting someone again whose link expired gives them a new one.
- Every role change, deactivation, reactivation, new link and revoked invite is recorded in the audit log, and changes to people are limited to 60 a minute per owner or admin. When Beacon can't be reached, deactivating, reactivating and revoking an invite offer "Try again" from their message. New API: `GET /admin/people`, `PUT /admin/people/{id}/role`, `POST /admin/people/{id}/deactivate` and `/reactivate`, and `POST` and `DELETE /admin/people/{id}/invite`, with the error code `last_owner`.

### Fixed
- The Admin pages' navigation no longer widens the page on narrow screens: it's now Spectrum 2 tabs, which fold into a menu when they don't fit, instead of links that ran off the edge below about 400px. It no longer shifts as the current page's name turns bold.
- Admin › People no longer shows invites in a table of fixed height that scrolled inside the page, with email addresses cut short beside an empty Actions column: the new list grows with the page, and its actions sit in a narrow column aligned with their header.

## [0.0.37] - 2027-01-02

Photos and link-preview images are now read in a separate, limited process, so a decoder bug set off by a hostile image meets that process's limits instead of running inside the server.

### Changed
- Every image is now read and decoded by `beacon-media-worker`, a small program the server starts for each image: uploaded photos, GIFs and link-preview images alike, their headers included. It starts with nothing in its environment (no settings, no database password) and no open files but its input and output, with limits on memory, CPU time and how long it runs, and no core dumps. On Linux it also can't grow files or start processes, and can't look into the server or other workers. If an image makes it crash, hang or go over a limit, the upload is refused with "This image couldn't be processed. Try another file." (or "This image takes too long to process. Try a smaller one."), the preview goes without its image, and the server carries on. It isn't a full sandbox yet: it runs as the same user as the server, so a worker taken over by a decoder bug could still read, delete or empty media files, signal the server, run another program and reach the network.
- The server checks the worker before it starts listening, and refuses to start if it's missing, if others can change its file, or if it could read the environment of the container's first process. The worker lives next to the server (`/app/beacon-media-worker` in the image); `BEACON_MEDIA_WORKER` points elsewhere and `BEACON_MEDIA_WORKER_MEMORY_MB` (passed on by both Docker stacks) caps its memory, 1024 MiB by default.
- Every `beacon-server` command, the health check included, now keeps its process out of reach of other processes of its user on Linux, so its environment can't be read through `/proc`. A passing health check says so in Docker's health log.
- Both Docker stacks now run Beacon without `init: true`, so the server is its container's first process. If you run Beacon from a compose file of your own, remove `init: true` from its service, or Beacon refuses to start. The NAS stack files are now version 3: run `scripts/deploy-nas.sh` to install them, and the auto-updater waits until you do.
- Uploaded photos are no longer read into the server's memory: the worker reads the file itself.

## [0.0.36] - 2027-01-02

The mobile app's building blocks take more after Spectrum 2: a blue progress circle and bar, toasts that confirm or offer Try again, a picker for choosing from a list, switches you can turn on from anywhere on their row, and overlapping avatars.

### Added
- A picker among the mobile app's building blocks, as in Spectrum 2: a field showing its label, the chosen option (or a placeholder) and a chevron, with help or an error message underneath, and an asterisk when it's required. Tapping it opens a tray listing the options, each with an optional icon and a line of explanation, and a checkmark on the chosen one. Screen readers hear the field's name and value together, then "Opens a list of options"; in the tray, each option is a radio button, selected or not; and focus goes back to the field when the tray closes. The directory's department and location filters in the mobile app will use it.
- Action sheets in the mobile app can show an icon and a line of explanation on each row, and, when they offer a choice, a checkmark on the chosen option.
- An avatar group among the mobile app's building blocks, as in Spectrum 2: a few people's avatars in an overlapping row, each outlined in the colour behind it, with "+3" after them when there are more people than avatars shown. Screen readers hear the group once, as "Ada, Ben and 3 others", rather than each avatar. It flips for right-to-left languages. Group conversations, and later who has seen a message, will use it. Avatars smaller than 28 points, as in the smallest groups, show one initial so it fits.
- A progress bar among the mobile app's building blocks, as in Spectrum 2, for the photo and attachment uploads to come: a label and the value ("Uploading photo", "40%") above a rounded bar like the acknowledgement meter's, filled in blue. While progress isn't known yet, a segment slides along it. Screen readers hear its name and how far along it is.
- The mobile progress circle can show how far along something is, not only that it's busy, and comes in Spectrum 2's three sizes, with a white or black version for use over photos.
- A toast among the mobile app's building blocks, as in Spectrum 2, ready for screens to use in place of alerts: a short message at the bottom of the screen, above the tab bar and the keyboard, in grey, blue, green or red with an icon, a Dismiss button and at most one action such as "Undo" or "Try again". Confirmations close themselves after 5 seconds, or longer if Android's "Time to take action" setting asks for it; errors and toasts with an action stay until dismissed, as on the web. One shows at a time, the newest first, and a toast that's touched or left behind when the app goes to the background waits. Screen readers hear each toast as it appears, with where to find its action ("Post deleted. Undo at the bottom of the screen."). With Reduce Motion toasts fade in and out instead of rising.

### Changed
- Privacy and "Who can post" on the mobile app's group form use Spectrum 2's radio group: the same options and explanations, now as plain rows rather than on a card. An option that can't be chosen, such as Closed or Secret for the company-wide group, still says why.
- Every loading spinner in the mobile app is now Spectrum 2's progress circle: a blue arc on a grey track that turns and grows, where it was the platform's grey spinner. Loaders in a page are a little larger and those inside a row or a button stay small. With Reduce Motion (Remove animations on Android) the arc stays still and fades gently in and out instead of turning.
- A mobile button that's been busy for more than a second now greys out under its progress circle, as in Spectrum 2, instead of keeping its colour.

### Fixed
- Switches in the mobile app, "Ask everyone to acknowledge" on a new announcement and "Allow multiple answers" on a poll, now turn on and off when you tap anywhere on their row, label included, not just the small switch. They look like Spectrum 2's switch, with an outlined track when off that's easy to see in light and dark. Screen readers hear each as one switch, with its label, its explanation and whether it's on, and keyboard users reach it in one step and see the focus ring around it.

## [0.0.35] - 2027-01-02

Closer to Spectrum 2 on the web: failed actions can be tried again from their message, pages show their shape while they load, names not in Latin script get a generic avatar, and announcements carry a badge.

### Added
- "Try again" in the web app's messages about actions that failed because Beacon couldn't be reached or ran into a problem: pinning and unpinning posts, deleting posts, comments and replies, closing polls, joining a group or asking to, cancelling a request, leaving, archiving and unarchiving a group, approving and declining requests to join, changing members' roles and removing members, ending and unpublishing announcements, revoking invites, signing other devices out, leaving a group chat, and starting a chat from someone's profile. It does the same thing again. A message with a button stays until you close it, so there's time to reach it. When Beacon refused the action instead (a group already has 3 pinned posts, say), the message says why and offers no button, since trying again wouldn't change the answer.

### Changed
- While a group, a post or a profile loads in the web app, the page shows grey placeholders where its heading, details, tabs and posts will be, in place of a spinner in the middle of the page, so the content arrives where you're already looking. Screen readers hear "Loading group…" (or "Loading post…", "Loading profile…") once, as the page's heading, and on a post's page the heading keeps focus when the post arrives. Other pages keep the spinner while they load.
- Avatars without a photo show initials only for names in Latin script, accented letters included ("Élodie Durand" is "ÉD"). A name with no Latin letters, such as one in Chinese, Greek or Cyrillic, or only emoji, gets a generic person on a grey circle instead of its first character, on the web and in the mobile app. In a name that mixes them, words that start with another script or with an emoji are skipped. Group tiles in the mobile app are unchanged.
- A pinned announcement's "Announcement" label is now a neutral grey badge instead of plain grey text, on the web and in the mobile app. Screen readers still hear it first, before the title.
- Adding people to a group now works like starting a chat: the same list of matches, with each person's job title and department, and choosing someone clears the search, ready for the next person. In both, a spinner shows while Beacon searches, a search that fails says so instead of finding no one, and screen readers hear how many people were found and who was added or removed.


## [0.0.34] - 2027-01-02

Times, counts and other small print on the web now share one style, and the counts and times you can press are easier to hit.

### Changed
- The web app's small print (times, counts, file sizes, hints and other details) comes from one shared definition: Geist Mono at a fixed 12px on a 16px line. It already looked that way; now it can't drift apart. That alone changes nothing on screen.
- Counts and times you can press, such as "4 comments", "Seen by 3", a poll answer's votes and an audit entry's time, are now one shared kind of button, and easier to hit: the area you can press is at least 24 pixels square, and 44 on touch screens (in the audit log, where the whole row opens the entry too, it stays 24), though the text stays just as small and where it was. Their names, keyboard use and focus ring are as before, and they no longer flash grey when tapped on a touch screen, like Beacon's other buttons.
- The version at the foot of the page ("Beacon 0.0.30 · abc1234") is small print throughout: signed in, its link to What's new was bold text at 14px beside a smaller commit; now it reads in the same small grey type as when you're signed out, underlined when you point at it, with the same larger pressable area as those buttons.
- Text that only screen readers hear, such as "your vote" in a poll or why a muted post stays quiet, is hidden in React Aria's standard way. The words are the same.

## [0.0.33] - 2027-01-02

Chat in the mobile app: your conversations in the Chat tab, live, with unread counts.

### Added
- Chat in the mobile app: the Chat tab lists your one-to-one and group conversations, latest first, with how many messages are unread in each ("99+" from 100) and a badge on the tab counting the conversations with unread messages. A conversation opens at its first unread message, under an "Unread messages" line; new messages arrive as they're sent (and screen readers hear them), older ones load as you scroll up, and messages render Beacon Markdown, links, mentions and hashtags included. Reading a conversation marks it read, at most once a second. Messages you send show at once as "Sending…", then "Sent"; one that couldn't go shows "Not sent" with "Try again", and is never sent twice, even if the first try did arrive. Start a one-to-one with "Message" on a colleague's profile, or a one-to-one or group (with a name, if you like) from "New chat"; see a group's people and leave it. A one-to-one with someone whose account is deactivated says why you can't write to it.
- The mobile app's building blocks for this: list rows you can select, with a checkbox (Spectrum 2's list view with multiple selection), and removable tags.

## [0.0.32] - 2027-01-02

Fixes from a visual check of the web app at every screen width, in light and dark: readable post headings and lists, clearer comments and search, nothing pushed off a phone's screen, and the whole width for pages on tablets.

### Changed
- On tablets held upright, and other screens narrower than 1024 pixels, the web app now keeps its navigation in the tab bar along the bottom, as on phones, so pages get the whole width. The side navigation used to take a third of the screen there, which cut off columns of the audit log.

### Fixed
- The "Skip to content" link, which appears when you press Tab at the top of any page, can be read again: it showed as an empty dark pill, its text the same colour as its background, in light and dark.
- Initials show in each person's own colour, a dark shade of the circle's hue, as designed, instead of always in grey.
- Headings in posts have their own sizes again: "###" was showing at 13px, smaller than the text around it. Bulleted and numbered lists in posts have their bullets and numbers back.
- The "+2" over a post's last image, when it has more than four, is white on the dark overlay again; in light mode it was almost black.
- Names and mentions in comments are easier to read: the comment background is lighter, so blue links reach 4.5:1 in light and dark.
- Mention and hashtag suggestions stay on screen on phones, instead of running off the right edge and making the page scroll sideways.
- On phones the composer's buttons wrap onto a second line rather than cutting off Post, and keyboard shortcut hints ("Ctrl+Enter to post") are hidden on touch screens.
- A post focused in a feed (Page Down, Page Up) shows Spectrum's blue focus ring, not the browser's black outline.
- Search matches stand out in dark mode.
- On the Security page, the button for signing out of the device you're using says "Sign out of this device", so it can't be mistaken for signing out a device you don't recognise.
- The sample data page counts chats and chat messages, says chats are included, and says what removing sample data does to them.
- Why you can't write in a chat uses curly apostrophes, like the rest of Beacon.
- The preview text in announcement banners is easier to read. Headings, paragraphs, list items and separate lines no longer run together: a dot ("·") now sits between them, unless punctuation such as a full stop or a colon already ends the line. A heading at the top of the post that repeats the announcement's title no longer shows again right under it.
- The navigation on your settings pages now lines up with the page below it on phones and tablets, where it used to sit further out than the page's own edge.


## [0.0.31] - 2027-01-01

Chat on the web: your conversations, live, with unread counts on the Chat tab.

### Added
- Chat on the web: Chat lists your conversations, latest first, each with its last message, when, and how many messages you haven't read ("99+" from 100), and the Chat tab and side navigation count the conversations with unread messages. Opening one shows its messages, with Markdown as in posts, day by day, grouped by person, with a line where the unread ones start; older ones load as you scroll up. New messages arrive as they're sent, and screen readers hear them; a conversation you're looking at is marked read as they come.
- Writing a message: Enter sends (Shift+Enter adds a line), up to 4,000 characters. It shows at once as "Sending…", then "Sent"; one that couldn't be sent stays as "Not sent", with a toast saying why, and "Try again" sends it once, even if the first try got through. You can't write to someone whose account is deactivated, and the field says so.
- Starting a chat: "New chat" finds people by name, email address, job title or department. One person opens your one-to-one with them; two or more start a group, which you can name. "Message" on someone's profile opens your one-to-one with them. In a group, More actions lists its people and lets you leave it; in a one-to-one, it opens their profile.

## [0.0.30] - 2027-01-01

Easier to see and to use in the mobile app: a focus ring for keyboard users, switches that stand out when off, Spectrum 2 text fields, and everyone's own colour in notifications.

### Added
- A radio group among the mobile app's building blocks, as in Spectrum 2: a question, its options (each with an optional line of explanation), help underneath, and an error message that turns the options red and is read out when it appears. The mobile "Report" sheet will use it for its reasons.

### Fixed
- Keyboard users on phones and tablets (an iPad or Android keyboard, an Android D-pad) now see where focus is: buttons, fields, search, segmented controls, checkboxes, radio buttons, switches, list rows, notifications and action sheet rows draw Spectrum 2's blue focus ring when they have keyboard focus, and not after a tap. iOS already draws its own highlight on controls with Full Keyboard Access, so there the ring appears on text fields.
- Switches are easier to see when off: the off track is now a mid grey, at least 3:1 against the page in light and dark, where it was a pale grey that almost disappeared on white.
- Notice alerts have their own icon, a diamond, as in Spectrum 2, so they no longer look like error alerts in everything but colour.
- Text fields in the mobile app follow Spectrum 2 more closely: its spacing inside the field, a darker border with focus, help text that's easier to read and greys out with the field, and an alert icon before every error message, so errors don't rely on colour alone. Search fields get the same darker border with focus.
- Notifications now show the initials of whoever did it in that person's own colour, on the web and in the mobile app, instead of grey for everyone.

## [0.0.29] - 2027-01-01

Profiles show the whole reporting line, from the top of the organisation down to the person's manager.

### Added
- A profile's reporting line now shows everyone the person reports to, from the top of the organisation down to them. On the web it's a trail of links at the top of the profile's Reporting line, which folds the people in between into a menu when there's no room for them all. In the mobile app it's a "Reports to" list, where a line of more than four managers shows the top, a "Show 3 more managers" row and the two nearest. The direct manager shows at once and the rest fills in; if the rest can't be loaded, the direct manager stays, with "Try again".

## [0.0.28] - 2027-01-01

Save posts to come back to, follow the ones you care about, and mute the ones that won't stop.

### Added
- Saving posts: every post's menu, on the web and in the mobile app, has "Save post" ("Remove from saved" once saved). Saved posts show "Saved" on the web, and are listed most recently saved first in Saved: a page on the web, linked from the account menu, the Me page and your own profile, and a screen on the mobile app's Me tab. Only you can see what you've saved. A saved post you can no longer read (deleted, or in a group you've left) drops out, and comes back if you rejoin. Up to 5,000 saved posts.
- Following posts: you follow a post when you write it or comment on it, and can follow any post you can read from its menu. You're told when someone comments on a post you follow ("Cy commented on a post you follow in Engines"), in one notification per post until you've read it, about its newest comment, however busy the thread. "Unfollow post" stops that, but replies to your comments and mentions of you still reach you; commenting again doesn't follow it again.
- Muting posts: "Mute post" stops every notification about a post, even mentions and replies, and hides the ones it already gave you until you unmute it; the unread counts change with it. The post stays in your feeds, marked "Muted" (only you see it), and screen readers hear that you won't be notified about it and where to unmute it. Unmuting follows it again if you wrote it or commented on it.
- Each change shows at once, and screen readers hear it once Beacon has it ("Post saved."); if it couldn't be made, it goes back, with a message saying why. Menu items say what they'll do from the post's current state, such as "Save post" or "Remove from saved".

## [0.0.27] - 2027-01-01

Chat arrives on the server: one-to-one and group conversations, live over the event stream, ready for the web and mobile apps.

### Added
- Chat on the server (not yet in the apps): one-to-one conversations (one per pair of people, whoever starts it) and group conversations of up to 250 people, with messages in Beacon Markdown of up to 4,000 characters, loaded in pages. Only the people in a conversation can read it or learn that it exists; organisation owners and admins get no exception. Someone added to a group sees what's said from then on, not before. A group's admins (its creator first) rename it, add and remove people and make others admins; anyone can leave, and when the last admin leaves, the person there longest takes over. Nobody can start a new one-to-one with a deactivated person, or write to one they already have. Sending is limited to 60 messages a minute, and repeating a send with the same `Idempotency-Key` sends it once.
- Unread chats: each person's "last read" marker in each conversation, moved by marking it read or by replying, gives each conversation an unread count, and `GET /me/unread-counts` now counts the conversations with unread messages ("99+" above 99) instead of 0.
- Three realtime events for chat: `message.created`, with the message, for everyone in the conversation (and only those who were there when it was sent, even when replaying); `conversation.updated` when a group is renamed or its people change; and `conversation.membership.changed` to someone added, made admin or removed, who hears nothing more of it from then on.
- Sample data includes chats: one-to-ones and team groups between sample people, and three one-to-ones and a group with the owner who adds it, with unread messages, so chat has something to show on staging. Removing sample data removes them, and a group whose sample admin goes gets a real admin.
- `@beacon/core` has the chat types, their limits, a conversation's title when it has no name ("Ada Lovelace, Bo Diddley and 3 others") and why a conversation can't take messages; `@beacon/realtime` has the chat events.

### Changed
- The iOS app's bundle ID is now `com.w1t.beacon`: `com.beacon.app` belongs to another developer on the App Store.

## [0.0.26] - 2027-01-01

Live updates in the mobile app: new posts, comments, reactions and seen-by counts show up as they happen.

### Added
- Live updates in the mobile app, over the realtime stream: comments, reactions, poll votes and seen-by counts change in place on the posts you're looking at, new comments appear at the end of an open post and its open threads, and others' edits and deletions show straight away. A post someone else deletes while you're reading it says so, rather than closing under you. Nothing new is slipped in under you: new posts wait behind a button at the top of the feed that says how many ("3 new posts", or "20+"), which shows them and takes screen readers to the first. Screen readers hear about new posts once, when the button appears.
- New notifications reach the Notifications tab's badge at once, company announcements are pinned on Home as soon as they're published (and go when they end, or when you acknowledge them on another device), and the Groups tab and a group's page update when you're added, removed or approved elsewhere. While live updates are on, the checks for new posts, comments, notifications and announcements slow from every minute to every five minutes, and pick up again if the connection drops. The app keeps one connection, to your own Beacon server, signed in with your session, picks up where it left off after a dropped connection, and lets it go 30 seconds after you leave the app, taking it up again when you come back.

## [0.0.25] - 2027-01-01

Company announcements in the mobile app: pinned at the top of Home until you acknowledge them, with a report of who has.

### Added
- Announcements pinned on the mobile app's Home: your pending company announcements sit above the feed, newest first, each with its title, who published it and when, and the start of what it says; tapping one opens the post. "Acknowledge" (or "Dismiss", when it doesn't ask to be acknowledged) shows progress and removes it once Beacon has recorded it, and only then do screen readers hear "Announcement acknowledged" (or "dismissed"); if it couldn't be recorded, it stays and an alert says why. They're checked every minute while Home is open, whenever you come back to Home or to the app, and when you pull to refresh, even if the feed below couldn't load.
- Making an announcement in the mobile app: organisation owners and admins get "Make an announcement…" in the action sheet of their own posts in the company group. It asks for a title (up to 120 characters) and whether to ask everyone to acknowledge it (on by default), says why when it can't be published, in the same words as the web, and opens the announcement's report once published.
- An announcement's report in the mobile app, for its author and owners and admins: Live or Ended, who published it and when, a meter of how many of its audience have acknowledged it ("12 of 40", read out in words), who has (with when) and who hasn't, a page at a time, and ending it or unpublishing it, each after asking. Owners and admins find every announcement, live and ended, under Me › Announcements, each opening its report.
- The mobile app's building blocks for this: a meter and a status light, as in Spectrum 2.
- `@beacon/core` checks announcement titles (`announcementTitleError`) and words acknowledgements (`acknowledgementWords`) for the web and mobile apps alike.

## [0.0.24] - 2027-01-01

Live updates on the web: new posts, comments, reactions and seen-by counts show up as they happen.

### Added
- Live updates on the web, over the realtime stream: comments, reactions, poll votes and seen-by counts change in place on the posts you're looking at, new comments appear at the end of an open thread, and edited or deleted posts and comments change or go, with focus moving to the next one if it was on them. Nothing new is slipped in under you: new posts wait behind a button at the top of the feed that says how many ("3 new posts"), which shows them and takes you to the first. Screen readers hear about new posts once, when the button appears.
- New notifications reach the bell and badges at once, and company announcements are pinned on Home as soon as they're published (and go when they end, or when you acknowledge them on another device). While live updates are on, the checks for new posts, comments, notifications and announcements slow from every minute to every five minutes, and pick up again if the connection drops. Each tab keeps one connection, to Beacon's own server only, picks up where it left off after a dropped connection, and lets it go after five minutes in the background, taking it up again when you come back.

### Fixed
- Screen readers no longer hear "Announcement acknowledged" when a pinned announcement you tried to acknowledge, without success, later ends on its own. If focus was on it, it moves to the next announcement.

## [0.0.23] - 2027-01-01

Company announcements on the web: pinned at the top of Home until you acknowledge them, with a report of who has.

### Added
- Announcements pinned on Home: your pending company announcements sit above the feed, newest first, each with its title (which opens the post), who published it and when, and the start of what it says. "Acknowledge" (or "Dismiss", when it doesn't ask to be acknowledged) shows progress and removes it once Beacon has recorded it; if it couldn't be, it stays, with a message saying why. New and ended announcements show up within a minute, and whenever you come back to Beacon.
- Making an announcement: organisation owners and admins get "Make an announcement…" in the menu of their own posts in the company group. It asks for a title (up to 120 characters) and whether to ask everyone to acknowledge it (on by default), and says why when it can't be published: the post is already an announcement, 3 are already live, or the hourly limit of 10 was reached.
- An announcement's report, for its author and owners and admins: how many of its audience have acknowledged it, who has (with when) and who hasn't, a page at a time, and ending it (unpinned for everyone, report kept) or unpublishing it (gone, the post stays), each after asking. Owners and admins find every announcement, live and ended, under Admin, each linking to its report.

### Fixed
- Searching for groups to join, or a group's members, with control characters in the search (such as a NUL) no longer fails with a server error: they count as spaces, as in search. A tampered page cursor for those lists, the org chart or the list of who hasn't acknowledged an announcement gets a validation error on `cursor` instead of a server error.

## [0.0.22] - 2027-01-01

Notifications arrive in the mobile app, with a badge on the tab.

### Added
- A Notifications tab in the mobile app: who mentioned you, commented on your post, replied to your comment or closed a poll you voted in, and where, newest first, with an excerpt and the time, in the same words as on the web. Pull to refresh; older ones load as you scroll. Tapping one opens the post, or the comment in place on it, and marks it read at once. "Mark all as read" marks everything up to the newest shown, and screen readers hear when it's done. Each row reads as one sentence, such as "Unread, Ana Silva mentioned you in Marketing, 5 minutes ago". A kind of notification the app doesn't know yet, from a newer server, still shows, as "Ana Silva was active in Marketing", and opens the post, so older versions of the app keep their badge right.
- An unread badge on the mobile app's Notifications tab, "99+" above 99, which screen readers hear with the tab's name ("Notifications, 3 unread"). It's checked every minute while the app is open, when you come back to it and when you open the tab, and marking read updates it at once.
- Links to a comment in the mobile app: a post's screen can open at a comment, or at a reply in its thread, loading earlier comments if need be, and moves screen readers to it.
- `@beacon/core` words each kind of notification (`notificationSummary`, with "was active in" for a kind the app doesn't know) and says where it leads (`notificationDestination`), for the web and mobile apps alike.

## [0.0.21] - 2027-01-01

Owners and admins can read the audit log: who changed what, and when.

### Added
- Admin › Audit log, for owners and admins: every audited change, newest first, with when it happened (to the second on hover or focus), who made it, what they did in words, and what it was about, linked where it has a page. Open an entry to see everything recorded about it. Filter by action or kind of action, by person (or Beacon itself), and by dates; more entries load with "Show more". Reading the log isn't recorded, and a secret group you aren't in stays nameless. Admins now see the Admin navigation too, with People and Audit log.

### Fixed
- A time past the year 9999 once in UTC, in a list's page cursor (who reacted, who has seen a post, who voted, announcements and who acknowledged them), is refused as an invalid cursor instead of causing a server error.

## [0.0.20] - 2027-01-01

Notifications arrive on the web: a bell with unread counts, and a list of what's new.

### Added
- A Notifications page on the web: who mentioned you, commented on your post, replied to your comment or closed a poll you voted in, and where, newest first, with an excerpt and the time. Opening one (a click, or Enter in the list) goes to the post, or to the comment in place, and marks it read at once. "Mark all as read" marks everything up to the newest shown, and "Show more" loads older ones. The list is one stop for the Tab key, and the arrow keys move through it.
- Unread counts on the web: a bell in the header on wide screens and a badge on the tab bar's Notifications item on phones, with unread chats beside Chat once chat arrives. Screen readers hear the count with the name ("Notifications, 3 unread"). The counts are checked every minute while Beacon is on screen and whenever you come back to it, and marking read updates them at once.
- Links to a comment: a post's page shows the comment a link points to in place, opening its thread for a reply and loading earlier comments if need be, and moves focus to it.
- The web app's building blocks for this: the header's notifications bell, unread badges in the side navigation and tab bar, and the notification list.

## [0.0.19] - 2027-01-01

A realtime event stream for the apps to come: signed-in clients hear within a second that something they can read has changed, and catch up after a dropped connection.

### Added
- For API clients: `GET /api/v1/realtime` upgrades to a WebSocket, signed in with the session cookie (from Beacon's own pages only) or a bearer token. It sends `{id, type, data, at}` messages when posts, comments, reactions, polls or seen-by counts change in groups the person can read (decided again as each is delivered), when company announcements are published or end, and when the person's own group memberships, requests to join or announcement acknowledgements change, or they get a notification (`notification.created`, with its ID and kind only, while it shows to them). Polls closing by themselves at their closing time send `poll.changed` too. Payloads carry IDs and small counts, so clients refetch only what they show. Reconnecting with `?cursor=` and the last message's `id` replays what was missed in the last 10 minutes (up to 1,000 events), or says `resync`. A `heartbeat` comes every 25 seconds, and every message type is in the OpenAPI document.
- `@beacon/realtime`: a TypeScript client for the stream, for the web and mobile apps. It reconnects with backoff and jitter, resumes after the last message, notices a silent server, stops when the session ends, and delivers typed events; its types are checked against the server's at compile time.
- For operators: migration `0012` adds the stream's tables, which keep events for 15 minutes. Each person may have 5 sockets open (and open 30 a minute), each IP address 1,000 and the server 10,000 (behind a reverse proxy, set `BEACON_TRUSTED_PROXIES`, or every client counts as the proxy, and let WebSocket upgrades through on `/api/v1/realtime`). Shutting down closes sockets with code `1001` and gives them 5 seconds.

### Security
- Signing out, or signing a device out, closes that session's sockets at once; deactivation closes them within 5 seconds. Sockets opened with the cookie from another site's page are refused. Cursors are sealed by the server, so they never show how much happened in groups a person can't read.

## [0.0.18] - 2027-01-01

Search: find people, groups, posts and comments, with suggestions as you type.

### Added
- Search, on web and mobile: people, groups, posts and comments, with matches highlighted. It finds only what you may see: active people, groups you can see (secret groups only if you're in them), and posts and comments in groups whose posts you can read now, never deleted ones. Words match in any form ("launches" finds "launch"), with "quoted phrases" and -word to leave a word out; #hashtags find posts that carry them. Suggestions of people and groups appear as you type. On web, search from the field at the top of every page; on mobile, the search button on Home.

## [0.0.17] - 2027-01-01

An org chart under People: everyone arranged by reporting line, on web and mobile.

### Added
- Org chart, under People on web and mobile. It starts from the top of the organisation and opens branch by branch, 100 people at a time. Each person shows their initials, name, job and number of direct reports, and lines join managers to their reports. On the web it's a tab beside the directory, laid out as a chart or as an indented list: arrow keys open and close branches, screen readers hear each person's level and position, and Enter opens a profile. On mobile you drill down one manager at a time, with the chain above them. "Show in org chart" on a profile opens the chart at that person, with their chain opened. It shows active people only; someone whose manager has left appears at the top.

## [0.0.16] - 2027-01-01

Choose a light or dark theme, or let Beacon follow your device.

### Added
- Theme: a new Options page in settings, on the web and in the mobile app, lets you pick System, Light or Dark. System, the default, follows your device's setting. Your choice is saved with your account, so it follows you to every device you sign in on, and only you can see or change it. It takes effect at once, with no flash of the other theme when a page loads.
- `GET /api/v1/me/preferences` answers the caller's own preferences, for now just the `theme` (`system`, where everyone starts, `light` or `dark`), and `PATCH /api/v1/me/preferences` changes them. They aren't part of the profile, so they never show in the directory or on a profile. `@beacon/core` has the `Theme`, `Preferences` and `PreferencesUpdate` types, checked against the API contract.
- The iOS app can be built on a Mac and uploaded to TestFlight for internal testers with `scripts/ios/testflight.sh`, signed with an App Store Connect API key and without any cloud build service; `scripts/ios/README.md` has the one-time setup. The app declares that it uses only exempt encryption, so TestFlight doesn't ask on every build.

### Fixed
- The iOS app's Release build compiles: Reanimated and Worklets are pinned to the versions Expo SDK 58 supports, where npm had installed newer ones that Expo's worklets adapter can't compile against.

## [0.0.15] - 2027-01-01

Link previews read no more than 8 MiB from a site, headers and all.

### Security
- Link previews count everything they read from a site, across redirects and the preview's image: at most 8 MiB in 8,192 reads, TLS, headers, interim responses and chunked framing included. Each response's headers may take 64 KiB and 100 fields, and a site may send 8 interim responses before its answer; past any limit, the fetch stops, keeping what a page had already shown. Responses compressed although Beacon asked for no compression are never unpacked, so compression bombs cost nothing. The server's own HTTP client replaces the library it used before, which couldn't count headers or interim responses.
- Link previews also count the encrypted records a site sends, at most 16,384, so a flood of tiny records, such as a key update before every byte, can't make Beacon spend CPU time the 8 MiB would still allow.

## [0.0.14] - 2027-01-01

Notifications arrive on the server: mentions, comments on your posts, replies and closed polls, with unread counts, ready for the apps to show.

### Added
- Notifications, on the server for now (the web and mobile screens come next). People are told when someone mentions them in a post or a comment, comments on their post, replies to their comment, or closes a poll they voted in, or when it closes by itself. Nobody is told about their own actions, or about posts they can't read, and each person hears of a comment once, in its most specific way. Edits tell only the people they add. Reactions and votes don't notify.
- `GET /api/v1/me/notifications` lists the caller's notifications, newest first: the kind, who did it, the group, the post and comment, and a plain-text excerpt of up to 140 characters, as the content reads now. Notifications about deleted posts and comments, or in groups the caller can no longer read, are left out, and aren't counted as unread.
- `GET /api/v1/me/unread-counts` answers `{notifications, chat}` for badges: notifications are counted up to 100, which stands for "99+", and `chat` is 0 until chat arrives. `POST /api/v1/me/notifications/{id}/read` marks one notification read, and `POST /api/v1/me/notifications/read` marks all of them, or with `upTo` those up to a given one; both answer with the new counts, and share a limit of 120 requests a minute per person.
- `@beacon/core` has the notification types (`Notification`, `NotificationsPage`, `UnreadCounts`, `MarkNotificationsReadRequest`), checked against the API contract.
- Notifications are deleted after 90 days, read or not, by the hourly clean-up.

## [0.0.13] - 2027-01-01

Company announcements reach the server: owners and admins pin a post for everyone until it's acknowledged, and see who has (the screens come next).

### Added
- Company announcements, in the API only for now: organisation owners and admins publish one of their own posts in the company group as an announcement (`POST /api/v1/announcements`), with a title and, unless they say otherwise, a request to acknowledge it. At most 3 announcements are live at once, and each person publishes at most 10 an hour.
- Pinned until acknowledged: `GET /api/v1/announcements/pending` gives each person the live announcements they haven't acknowledged yet, newest first, with what the announcement banners show (title, excerpt, author, group, time, whether acknowledgement is asked for). `POST /api/v1/announcements/{id}/acknowledge` acknowledges one, or dismisses it when acknowledgement isn't asked for; repeating it changes nothing, and who and when are recorded.
- Acknowledgement tracking, for an announcement's author and the organisation's owners and admins: how many of its audience have acknowledged it, and who has and who hasn't (`GET /api/v1/announcements/{id}/acknowledgements`). The audience is everyone in the company group who can sign in, but the author: now while it's live, and as it was when it ended.
- Ending an announcement (`POST /api/v1/announcements/{id}/end`) unpins it for everyone and keeps its report; un-publishing it (`DELETE /api/v1/announcements/{id}`) takes it back. The post stays either way; deleting the post ends its announcement too. Publishing, ending and un-publishing are audited. `GET /api/v1/announcements` lists live and ended announcements.
- New problem codes: `announcement_exists`, `announcement_limit` and `announcement_ended`.

## [0.0.12] - 2027-01-01

Your account button is back in the top-right corner.

### Fixed
- The account button sits at the far right of the header again; since 0.0.11 it had drifted next to the search field on wide screens.

## [0.0.11] - 2027-01-01

Everyone's initials sit on their own colour from the Spectrum 2 palette, starting with your account button.

### Added
- People without a profile photo show their initials on a colour of their own, picked from their account so it's the same everywhere, on the web and in the mobile app: your account button at the top right, the Me page, profiles, posts, comments, reaction and seen-by lists, mention suggestions and group members. The 17 colours come from the Spectrum 2 palette, and the initials stay readable on every one, in light and dark themes.

## [0.0.10] - 2027-01-01

On phones the web app has a tab bar along the bottom, and a Me page.

### Added
- Mobile web tab bar: below 768px wide, Home, Groups, Chat, Notifications and Me sit in a bar along the bottom of the screen instead of a menu behind the header. The Me page has your profile, settings and sign-out. Chat and Notifications say they're on their way until those features arrive, on the web and in the mobile app alike.

### Fixed
- Keyboard focus is never hidden behind the sticky header or tab bar, error messages no longer cover the tab bar on phones, the Me tab is highlighted only on your own profile, and Admin shows as the current section on admin pages.

## [0.0.9] - 2027-01-01

Screen readers hear comments, reactions, polls and uploads through one shared announcer.

### Changed
- Screen-reader announcements for comments and replies, reactions, poll votes and uploads now come from one shared live region on the web. A message said twice is heard twice, and each is cleared a few seconds after it's spoken, so it isn't read out again at the end of a later page. Nothing changes on screen.

## [0.0.8] - 2027-01-01

The Groups and People pages grow with their lists and the whole page scrolls, so the version number stays at the bottom instead of being covered.

### Fixed
- Groups and People grow with their lists, and the whole page scrolls, so the version number stays at the bottom, after them. On Groups, the list spilled out of its box over the version number, and Discover kept loading more groups on its own until it had them all. Discover and the people directory now show 25 more at a time from a "Show more groups" or "Show more people" button under the list. Focus then moves to the first new one, or to "Try again" if they couldn't be loaded.

## [0.0.7] - 2027-01-01

Organisation owners and admins join closed groups straight away, without asking.

### Changed
- Organisation owners and admins join closed groups straight away instead of asking, on web and mobile: they see Join group, not Ask to join, also beside a request they'd already made, which joining closes. They join as members, and each such join is audited. Secret groups stay hidden from them, and archived groups still can't be joined.

## [0.0.6] - 2027-01-01

Sample data for trying Beacon out: owners fill a staging server with a made-up company, and remove it again.

### Added
- Sample data: owners can fill a staging server with a made-up company of 50, 300 or 3,000 people (reporting lines, groups, posts, comments, reactions, polls) and remove it again, from Admin › Sample data. Removing it also deletes what real people added inside sample groups or on sample posts. It's on only where `BEACON_SAMPLE_DATA` is `on`, which the NAS staging stack sets; it's off everywhere else.
- Server setting: `BEACON_SAMPLE_DATA`, `on` or `off` (the default). The NAS Compose file sets it to `on` unless `.env` says `off`, and the self-hosting one leaves it off. The NAS gets it with its next `scripts/deploy-nas.sh`, which the auto-updater doesn't run.

## [0.0.5] - 2027-01-01

0.0.4's comments, reactions, polls, seen-by, photos, files and link previews reach the server: its image builds again.

### Fixed
- The server's Docker image builds again. Its dependency step now copies the patched copy of `image-webp` kept in `vendor/` before `cargo chef cook`, which can't resolve the patch without it, so 0.0.4 never reached a server. `scripts/test/nas_test.sh` checks that the build copies every `[patch]` path before that step.

## [0.0.4] - 2027-01-01

Comments, reactions, polls and seen-by; photos, files and link previews; and a What's new page.

### Added
- Comments on posts, on web and mobile, in Beacon Markdown with @mentions, and one level of replies: a reply to a reply joins the same thread. Members of the post's group comment; authors edit their comments, and earlier versions are kept; authors, group admins and moderators delete them, which hides a comment's replies too. Archived groups take no new comments.
- Reactions to posts and comments: like, love, celebrate, thanks, insightful, funny and sad, one per person on each, with counts and a list of who reacted, by reaction.
- Polls: a post can ask its question with 2 to 10 options, single or multiple choice, and close by itself at a time from 5 minutes to 90 days ahead. Members vote, change and withdraw their votes while it's open; everyone who can read the post sees the results and who voted for what. The author, group admins and moderators can close a poll early.
- Seen-by: everyone who can read a post sees how many people have seen it, and its author and the group's admins and moderators see who.
- Photos and files on posts, up to 10 on each in place of a poll. Photos can have descriptions, edits can add, remove and reorder attachments, and a post with some needs no text. Photos (JPEG, PNG, GIF and WebP) are cleaned on the server: turned upright, stripped of their metadata (location and camera details included; only the colour profile's colour data stays) and stored in three sizes, with GIFs still animated. They show in a grid and open full size in a viewer. Other files are kept as uploaded and only ever downloaded. Uploads that never make it into a post are deleted after 24 hours, and files an edit removes, after 30 days.
- Link previews: a post's first link gets a card with the page's title, description, site name and image. The server fetches and stores them, so readers' devices never contact the linked site. Composers show the preview before posting, and authors can turn it off for a post; posts with photos, files or a poll have none.
- A What's new page in the web app, with each release's highlights and changes, newest first. The version in the app's footer links to it.
- Server settings: `BEACON_MEDIA_DIR`, where uploads are kept; `BEACON_UPLOAD_MAX_MB`, the largest upload in MiB (1 to 2048, 100 unless set); `BEACON_LINK_PREVIEWS`, `on` or `off`; and `BEACON_LINK_PREVIEW_DENY`, addresses link previews never fetch from. The Compose files set `BEACON_MEDIA_DIR` to their media volume and pass the others on from `.env`.
- NAS: uploads live in a second Docker volume, `beacon-staging_media`, which deploys create when it's missing; the database dumps don't include it. The stack files now carry a version, 2 with this release, and the auto-updater doesn't deploy a release that needs newer stack files than the NAS has: it asks for `scripts/deploy-nas.sh` instead. Updaters installed before this release don't check, so run `scripts/deploy-nas.sh` before releasing 0.0.4 or straight after (see `docs/ops/nas.md`). For self-hosting, `deploy/compose.yaml` keeps uploads in a `media` volume.

### Changed
- The server needs `BEACON_MEDIA_DIR`, a directory it can write to, and refuses to start without it, so a stack without a media volume can't keep uploads inside its container. `/api/ready` also checks that the directory can be written to, and its answer stands for 5 seconds. `scripts/dev/env.sh` sets it to the checkout's `.data/media`.
- NAS deploys switch PostgreSQL to another volume only when `.env` asks for it with `BEACON_SWITCH_DB_VOLUME`, and the new `beaconctl start` starts Beacon again without recreating PostgreSQL. `scripts/deploy-nas.sh` won't put older stack files back without `--allow-older-stack`.

### Security
- Images are decoded and encoded again on the server, so none is stored as it came. Image bombs are refused before they're decoded: images over 64 megapixels or 16,384 pixels on a side, GIFs over 1,000 frames or 250 megapixels in all, and image files over 128 MiB. An image that takes over 15 seconds is refused too, and at most two are processed at once, within 768 MiB of memory. Uploads are typed by their bytes, never by what the client says, and every file that isn't an image, SVG and HTML included, is served only as a download, under a sandboxing content security policy. Photos and files follow their post: whoever can't read the post gets "not found".
- Link previews are fetched only by the server, over `http` and `https` on ports 80 and 443, and only from public addresses: private, loopback, link-local and other special-purpose ranges are never fetched, however a link or its redirects spell them, and `BEACON_LINK_PREVIEW_DENY` adds the organisation's own addresses. Each fetch is limited in time and size, at most two run at once, and each person gets a share; nothing sent identifies the organisation or the person.
- Links whose host a browser would read differently from the text (an overlong host, a backslash before an `@`, a look-alike full stop) show as text, not links.
- New limits per person: comments count towards the 20 a minute for creating posts and groups; reactions and poll votes share 120 a minute; reports of seen posts get 60 a minute; post edits, uploads and link previews get 30 a minute each. Comments removed and polls closed by someone other than their author are audited.

### Fixed
- Composers warn about every line the server would refuse for its indent, such as a numbered item indented under another, and name the same line.
- The web composer asks for text that shows before sending, as the server does, so a body of invisible characters alone is no longer sent only to be refused.
- Retrying a post that may have gone through can no longer post it twice, on web and mobile: retries keep the first try's `Idempotency-Key` even after the server refuses one (for the rate limit, say). On the web, a post sent as the session ends signs out like any other request and is kept for its author; nothing of it reaches whoever signs in next.
- A bare link followed by a right-to-left mark, common in Hebrew and Arabic text, ends before the mark instead of taking it in.
- NAS deploys: a failed switch of database volume never leaves Beacon stopped without saying so, nor lets a reboot start it on an empty database, and a deploy that can't tell which volume PostgreSQL has changes nothing. An empty database with a deployed version is always refused. A restore whose `DROP DATABASE` failed or was cut short no longer reports the database unchanged. Recovery steps start Beacon without recreating PostgreSQL, and `scripts/deploy-nas.sh` says when rebuilding the auto-updater fails.

## [0.0.3] - 2026-12-31

Groups, posts in Beacon Markdown and feeds, on web and mobile.

### Added
- Groups: open groups anyone can join, closed groups people ask to join, and secret groups that only their members can find. Anyone can create a group and becomes its admin. Admins and moderators add people, answer requests and remove members; admins change roles and settings and archive groups. A group always keeps an admin.
- A company-wide "Everyone" group: setup creates it (instances set up earlier get it on upgrade), everyone is in it with their organisation role, and nobody can leave it.
- Posts in Beacon Markdown (CommonMark with strikethrough, bare links and chat-style line breaks; raw HTML shows as text and images as links), with @mentions of people and #hashtags. Authors edit their posts, and earlier versions are kept; authors, group admins and moderators delete them, and admins and moderators pin up to three per group.
- Feeds: a home feed of your groups' posts with a "New since you last looked" marker, a feed for each group with its pinned posts first, and a feed for each hashtag. Feeds check for new posts every minute and when you come back, without moving what you're reading.
- A WYSIWYG composer on the web, with Markdown shortcuts, a toolbar and suggestions for people and hashtags; a post the server refuses stays in the feed to send again, edit or discard. On mobile, a composer with a Markdown toolbar, suggestions above the keyboard and mentions shown as names.
- Group pages with posts, details and members, and screens to find, create and manage groups, on web and mobile.

### Security
- Who can see what is decided in one place. Secret groups, their posts, members and hashtags answer "not found" to everyone outside them, organisation owners and admins included, and stay out of feeds and hashtag counts. Closed groups show their posts to members only.
- Post bodies are checked on the server: up to 20,000 characters with something visible, no control characters but tab and newline, at most 50 mentions and 30 hashtags, and nothing the apps would show differently from what was written (lists and quotes nested 20 deep, or lines indented so they could show as code). Posts are never rendered as HTML, and only `http`, `https` and `mailto` links become links.
- Posting is safe to retry: repeating a request with its `Idempotency-Key` returns the original post, and a key reused for a different post is refused.
- Creating posts and groups shares a limit of 20 a minute per person. Group changes and moderators' actions on posts are audited.

### Fixed
- NAS deploys: PostgreSQL moves to the configured volume with Beacon stopped, whatever the Compose version. A database that can't be queried, or whose volume isn't recorded, is no longer taken for an empty one. Backups wait for an unfinished restore, a restore always tries its safety dump first and says when a failed restore left the database unchanged, and logs of background runs belong to the stack's owner.

## [0.0.2] - 2026-12-31

First-run setup, sign-in, invites, profiles and the people directory.

### Added
- First-run setup: whoever opens a fresh Beacon with the one-time setup token (printed in the server log, or by `beacon-server setup-token`) creates the organisation and becomes its owner.
- Sign-in with email and password on web (HttpOnly session cookie) and mobile (bearer token kept in the device's secure storage), sign-out, and a list of signed-in devices where you can sign out of any of them.
- Invites: owners and admins create invite links to share by hand (no email yet); only owners can invite or revoke admins. Accepting an invite creates the account.
- Profiles you can edit, and a people directory with search, managers and direct reports, on web and mobile.
- An audit log of setup, invites, sign-outs and profile changes.
- Accounts are keyed on identity provider, tenant and subject, ready for Microsoft Entra ID sign-in.

### Security
- Passwords hashed with Argon2id, with length and common-password checks; one answer for every failed sign-in.
- Rate limits on sign-in, setup and invite acceptance. Repeated wrong passwords hold back only the addresses they came from, so nobody can lock a colleague out.
- Cookie sessions require the `X-Beacon-Client` header and a same-origin `Origin`; forwarded client addresses are trusted only from proxies listed in `BEACON_TRUSTED_PROXIES`.
- Names reject invisible and text-direction control characters; request bodies reject unknown fields.

## [0.0.1] - 2026-12-31

The walking skeleton: the server, the web shell, the mobile app and NAS deployment.

### Added
- Research notes (feature priorities and roles, Spectrum 2 implementation, client stack), system design and the v0.0.1 plan.
- Monorepo scaffold: Rust and npm workspaces, pinned toolchains, developer environment script.
- One-time NAS access bootstrap script.
- Server skeleton in Rust: health and readiness endpoints, configuration, database migrations on startup, the OpenAPI contract, security headers on every response and structured logs.
- Web app shell on React Spectrum 2, with Switzer and Geist Mono, responsive navigation and no third-party requests.
- Spectrum 2 design tokens, a React Native component kit and the mobile app shell, which connects to a Beacon server.
- Container image and Compose stack, NAS deploys from the Mac with backups and automatic rollback, an auto-updater on the NAS and the release script.
