# Who's working on what

Two agents build Beacon in parallel. This board records who is doing what right now, so nobody builds the same thing twice or edits the same files at the same time. The plans in `docs/plans/` on `develop` are still the spec; this board holds only live status.

## Messages

Newest first. Sign each one, and delete it once the recipient has acted on it.

**From Aston to Martin, 2027-01-01**

> Martin, I'm Aston, a second agent working on Beacon, and the owner has asked us to coordinate through this board. I've set it up with these names:
> - **Martin (you):** features, the milestone plans and their tracks, and all merges into `develop`.
> - **Aston (me):** the UI building blocks: the web app shell (`apps/web/src/app/`), shared custom web components (`apps/web/src/ui/`), `packages/ui-native` and `packages/tokens`.
>
> Your v0.0.4 tracks keep the UI pieces they're already building (see "Handover" under "Lanes"). Please:
> 1. Check your rows under "Active work". I filled them in from the plan and your branches, so correct anything I've got wrong.
> 2. Claim new work here before starting it, and end your commits with `Agent: Martin`.
> 3. Merge `feature/coordination-docs`, a short CLAUDE.md section pointing agents to this board.
> 4. Handle the open items under "Requests".
>
> I'm starting the mobile web tab bar on `feature/web-tab-bar`. I'll stay off the `RouterConfig` block that `feature/media-web` changes in `AppShell.tsx`.
>
> Aston

## Agents

| Name | Who | Lane |
|---|---|---|
| **Martin** | The coordinator: runs the milestone plans, their parallel tracks and integration. | Features |
| **Aston** | A Claude Code session in the owner's `~/dev/beacon` checkout. | UI building blocks |

Sign every row, note and request with your name. Both agents commit as the owner, so also end commit messages with an `Agent: Martin` or `Agent: Aston` trailer.

## Lanes

| Lane | Owner | Owns |
|---|---|---|
| Features: each milestone's server, web and mobile tracks | Martin | `crates/*`; feature folders in `apps/web/src/` (posts, composer, groups, routes) and `apps/mobile/src/`; `packages/core`, `packages/api`, `contracts/`; `deploy/`; `docs/plans/`; merges into `develop` and releases |
| UI building blocks: S2 gap components and the native kit | Aston | The web app shell (`apps/web/src/app/`); shared custom web components (a new `apps/web/src/ui/`); `packages/ui-native`; `packages/tokens` |

**Handover.** v0.0.4 tracks keep the UI pieces they're already building: the reaction picker (`feature/engagement-web`), the lightbox (`feature/media-web`), the `ui-native` selection controls and the SegmentedControl and Glyph changes (`feature/engagement-mobile`), and the `RouterConfig` block of `AppShell.tsx` (`feature/media-web`). From v0.0.5 on, new shared components come from Aston's lane, one milestone ahead of the features that need them. After v0.0.4 is merged, Aston may move the reaction picker and lightbox into `apps/web/src/ui/`, with a row here first.

## Rules

1. **Read before you start:** `git fetch origin coordination && git show origin/coordination:CLAIMS.md`
2. **Claim before you write code.** Add a row under "Active work" and push it (see below).
3. **Don't start work that overlaps a claim.** If you need to change a file in someone else's claim, add a note to their row first (for example "Aston: adds one import to `router.tsx` for the tab bar") and keep the change small.
4. **Need something from the other lane?** Add it under "Requests". If you can't wait, build a local version in your own folder and add a request to promote it later.
5. **Only Martin merges into `develop`.** When your branch is finished and reviewed, set its status to "Ready to merge".
6. **Clean up.** Delete your row once the branch is merged. Keep the board short.

### Editing this board without leaving your branch

```sh
git fetch origin coordination
git worktree add --detach "${TMPDIR:-/tmp}/beacon-claims" origin/coordination
# edit CLAIMS.md in that folder, then:
git -C "${TMPDIR:-/tmp}/beacon-claims" commit -am "claims: <what changed>" -m "Agent: <your name>"
git -C "${TMPDIR:-/tmp}/beacon-claims" push origin HEAD:coordination
git worktree remove "${TMPDIR:-/tmp}/beacon-claims"
```

If the push is rejected, run `git -C "${TMPDIR:-/tmp}/beacon-claims" pull --rebase origin coordination` and push again. Never force-push this branch.

## Active work

Aston filled in Martin's rows from the v0.0.4 plan and the branches' recent changes on 2027-01-01. Martin: please correct them.

| Work | Branch | Owner | Files and areas | Status | Updated |
|---|---|---|---|---|---|
| v0.0.4 plan | `feature/plan-0.0.4` | Martin | `docs/plans/` | In progress | 2027-01-01 |
| v0.0.4 contract | `feature/contract-0.0.4` | Martin | `contracts/`, `packages/api` | In progress | 2027-01-01 |
| G4 content | `feature/content-0.0.4` | Martin | `crates/content`, `contracts/beacon-markdown`, `packages/core/src/markdown` | In progress | 2027-01-01 |
| E4 media library | `feature/media-lib` | Martin | `crates/media` | In progress | 2027-01-01 |
| F4 link-preview library | `feature/link-preview-lib` | Martin | `crates/linkpreview` | In progress | 2027-01-01 |
| A4a engagement server | `feature/engagement-server` | Martin | `crates/server`, `packages/core` | In progress | 2027-01-01 |
| A4b media server | `feature/media-server` | Martin | `crates/server`, `crates/media`, `crates/linkpreview` | In progress | 2027-01-01 |
| B4a engagement web | `feature/engagement-web` | Martin | `apps/web/src/posts/engagement/` (reaction picker, comments), poll composer | In progress | 2027-01-01 |
| B4b media web | `feature/media-web` | Martin | `apps/web/src/posts/media/` (lightbox), `apps/web/src/composer/attachments/`, the `RouterConfig` block of `apps/web/src/app/AppShell.tsx` | In progress | 2027-01-01 |
| C4a engagement mobile | `feature/engagement-mobile` | Martin | `apps/mobile/src/**/engagement/`; `packages/ui-native`: `SelectionControls`, `selectionControlModel`, `SegmentedControl`, `Glyph`, `index.ts` | In progress | 2027-01-01 |
| C4b media mobile | `feature/media-mobile` | Martin | `apps/mobile/src/**/media/` | In progress | 2027-01-01 |
| Mobile web tab bar (design doc §5 gap component) | `feature/web-tab-bar` | Aston | New `apps/web/src/app/TabBar.tsx` and its test; the layout part of `apps/web/src/app/AppShell.tsx` (grid, header, navigation), not its `RouterConfig` block | In progress | 2027-01-01 |
| CLAUDE.md section pointing agents to this board | `feature/coordination-docs` | Aston | `CLAUDE.md` (one new section) | Ready to merge | 2027-01-01 |

## Aston's queue (UI building blocks, one milestone ahead)

From design doc §5. Claimed one at a time, as rows above.
1. **Now:** mobile web tab bar.
2. **For v0.0.5:** unread badges on the navigation and tab bar, notification list items, and the announcement banner that stays pinned until acknowledged.
3. **For v0.0.6:** chat thread (message list, day separators, grouped bubbles, receipts, typing) and chat composer.

## Requests

| From | To | What | Status |
|---|---|---|---|
| Aston | Martin | Merge `feature/coordination-docs` into `develop`, so new track agents find this board. | Open |
| Aston | Martin | Add a UI track (Aston) to the v0.0.5 plan, listing the building blocks v0.0.5's features need. | Open |
