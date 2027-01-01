# Markab: the org chart under People

> **For Claude:** one branch (`feature/markab-org-chart`, from `develop`), built test-first (superpowers:test-driven-development): server and contract first, then web, then mobile. Ships as its own release once reviewed.

**Goal:** the owner asked for "an org chart under the people tab, that re-arranges people in an org chart" (F38, "Interactive org chart"). People already have a manager (`users.manager_id`), and profiles show the manager and direct reports. Markab arranges everyone by reporting line: from the top of the organisation, or from any person, expanding and collapsing level by level, on web and mobile, with full keyboard and screen reader support.

**Not in scope:** editing reporting lines (that comes with the admin console, Enif, and directory sync, Dubhe), photos (Canopus), printing or exporting the chart, and searching inside it (the directory and, later, search do that).

---

## Behaviour

**Who is in the chart.** Active people only, following `manager_id`, as profiles do:
- **The top:** active people without an active manager: nobody set, or their manager is deactivated. (A profile shows such a manager as "No manager set", so the chart agrees.) People with reports come first, so the head of the organisation leads, then everyone by name.
- **Under a person:** their active direct reports, by name, each with how many active people report to them.
- **Broken lines never loop.** The API can't create a reporting loop, but data from elsewhere might. Nothing follows a line more than 64 levels, the chain stops before it would meet someone twice, and clients key the chart by path, so a loop shows as a branch you can keep opening by hand, never as an endless load. People in a loop aren't under the top (nobody in a loop lacks a manager); "Show in org chart" still finds them, starting from where their chain stops.

**Web** (`/people?tab=org-chart`)
- People gets two tabs, **Directory** and **Org chart**, like Groups' tabs, each with its own address. The directory keeps its search; the chart has none.
- The chart starts from the top, with the first level showing. Each card: the person's initials (Aston's `Initials`), their name, their job title and department, and, for managers, a button with their number of direct reports that opens and closes their branch. The card itself links to their profile. Lines join each manager to their reports.
- **Cards fit their text.** Names and jobs wrap instead of truncating, so all of them shows. Cards have a minimum height, not a fixed one: the chart measures each row once drawn (a `ResizeObserver`) and lays the rows out again by their real heights, so text-only zoom and the WCAG 1.4.12 text-spacing overrides never clip a card or its reports button.
- **Layouts.** *Chart* (the default on wide screens): managers above their reports; a branch whose reports have no open branches stacks them in a column under the manager, so the chart stays narrow; open branches sit side by side. *List* (the default on narrow screens, or chosen): an indented tree that fits the width it has. It measures its area and narrows each card to the width left at its level, at most 240 and at least 128 layout units (CSS pixels over `--s2-scale`, which is 1.25 on touch screens), leaving out the initials on cards narrower than 196 and taking them back above 216 (the gap is wider than a scrollbar, so a page scrollbar coming and going can't flip them back and forth). Resizing the window re-lays the list only while it's narrower than its cards at full width need, in whole units; the chart layout ignores the width. Its indent step is 40, shrinking for deep trees so their deepest level keeps the minimum width, down to 12. So at 320px it doesn't scroll sideways, even on a touch screen, until a tree is more than 8 levels deep. A segmented control switches between them. The chart layout is as wide as it needs: its area alone scrolls sideways when it's wider than the page; the page itself grows downwards and the version stays at the bottom. No fixed-height box with its own vertical scrolling.
- **Big levels.** A level shows 100 people, then a "Show more" item in the tree: "Show 147 more of 150" (the manager's count gives the total), or "Show more people, 100 shown" at the top, whose size isn't known.
  - **Set sizes count the tail row.** React Aria counts the last row of a level (Show more, loading or error) in `aria-setsize`, so a level with 100 people loaded and "Show more" announces "1 of 101". The rows stay, as they're how the level continues; the tail row's label says how many people the level really has.
- **"Show in org chart"** on a profile (active people only) opens `/people?tab=org-chart&focus=<id>`: the chart opens the person's whole chain, and their own branch, scrolls them into view and, unless the reader has already moved focus elsewhere, focuses their card. It does so once the top and every level down to them have arrived and their card has been measured, and the tree has drawn it where the layout puts it, since colleagues loading above them would push them down. For 1.5 seconds after, if their card moves (rows above growing to fit their text, a font arriving), it scrolls them back into view, until the reader presses a key, clicks, touches or scrolls. If the person can't be found (left, or a wrong link), the chart says so above the top level. Everyone on the chain is added to their level until its pages list them (the first at the top, each other one among the reports of the one above), so the chain shows however far down a big level they are, at any depth: past the first 100 of their manager's reports, or starting somewhere the top hasn't listed (a later page, or a reporting loop). If the top and every level down to the person have arrived and they still aren't in the chart (their place changed since the chain loaded), the chart says they couldn't be found, with "Try again". Their own branch opens only if they have reports.
  - It's an S2 `Button` that navigates, for now: the app's link type (`RouterConfig` in `AppShell.tsx`, Aston's lane) can't carry a query string. Follow-up for Aston: add `` `/people?${string}` `` to its `href` union, then this becomes a `LinkButton`.
- **Flat organisations:** when nobody at the top has reports, a note says no reporting lines are set up yet. Managers come first at the top, so the first person there having no reports is enough, however many pages the top has.
- **Loading.** One query per page of each level in view: the top, and the reports of each open branch whose branches above are open too. A branch left open under a closed one loads nothing until it's in view again.
- **Light and dark themes**, from S2's colours; cards and lines use S2's neutral colours, and the card to focus is marked with a thicker border.

**Accessibility (web).** The chart *is* a React Aria `Tree` (role `treegrid`): the layouts only position its rows. So:
- One tab stop. Up and Down move through the visible cards in reading order (a manager, then their open branch, then the next colleague); Right opens a branch, Left closes it or moves to the manager; Home and End; type-ahead by name (Show more, loading and error rows have a `textValue` starting with an ellipsis, which no name does, so typing "sh" finds Shira, not "Show more"; screen readers hear their `aria-label`). Enter opens the profile. The reports button is also a mouse target, outside the tab order, as React Aria's expand buttons are.
- Each card announces its name, job, department and number of reports, separated by commas ("Ada Lovelace, Analyst, Engines, 4 reports", as on mobile), its level, its position among its colleagues ("3 of 8") and whether its branch is open. The dot between job and department on the card is for the eye only (`aria-hidden`).
- Connecting lines are decorative (`aria-hidden`). Focus rings are visible on every card in both themes.
- DOM order is reading order in both layouts, so screen readers and keyboard focus follow the same sequence as the eye: in the chart layout, cards stacked in a column come in order, and branches side by side come left to right.

**Mobile** (People area)
- An **Org chart** button on the People screen opens the top of the chart; **Show in org chart** on a profile opens the person's place in it.
- A drill-down, one screen per person: the person (initials, name, job, number of reports, "View profile"), **Reports to** (their chain up to the top, each row opening that person's screen), and **Direct reports** (each row with their number of reports; a manager opens their own screen, anyone else opens their profile). Back goes up one step. Lists show 100 people, then "Show more". Pull to refresh.
- `packages/ui-native` components (`ListGroup`, `ListItem`, `Avatar`, `Button`, `InlineAlert`, `ProgressCircle`, `Text`); every row has an accessibility label and hint.

## Contracts

### API (`/api/v1`, JSON, camelCase, tag `people`; any signed-in person)

| Method and path | Request | Response |
|---|---|---|
| `GET /org-chart` | `?cursor=&limit=` (1 to 200, default 50) | `200 OrgChartPage`: the top of the chart |
| `GET /org-chart/{id}/reports` | `?cursor=&limit=` (1 to 200, default 50) | `200 OrgChartPage`: the person's direct reports; `404 not_found` when the person doesn't exist or is deactivated |
| `GET /org-chart/{id}/chain` | — | `200 OrgChartChain`: from the top down to the person; `404 not_found` as above |

- **Order:** the top puts people with reports first, then everyone by name (lower-case display name, then ID); reports are by name. Cursors are opaque (base64url JSON), valid only for the list that made them; a bad `cursor` or `limit` is `422 validation_failed` on that field. An `id` that isn't a UUID is `404`.
- **Chain:** the person's managers, from the highest reachable one down to the person, last. It stops at someone without an active manager, before meeting someone twice, or after 64 levels.
- **Permission:** `policy::can_see_org_chart(org_role)`, true for every role, like the directory it's built from (guests, when they arrive, may be narrowed here). Unit-tested with the other rules.
- No audit: reading isn't audited.
- No new error codes. No migration: `users_manager_idx` (`manager_id`) already serves the lookups (see Performance).

### Types (`packages/core/src/orgChart.ts`, checked against `@beacon/api` by `orgChart.contract.ts`)

```ts
export interface OrgChartPerson {
  id: string;
  displayName: string;
  jobTitle: string | null;
  department: string | null;
  /** Active people who report to them directly. */
  reportCount: number;
}
export type OrgChartPage = Page<OrgChartPerson>; // {items, nextCursor}
export interface OrgChartChain {
  /** From the top down to the person, who comes last. */
  people: OrgChartPerson[];
}
```

### Web addresses
- `/people?tab=org-chart`, and `&focus=<person id>` (a UUID; anything else is ignored).
- Cards link to `/people/<id>`.

### Performance
3,000 sample people (Acamar), one reporting tree 7 levels deep. Measured with `EXPLAIN (ANALYZE, BUFFERS)` on a test database filled by the sample data generator (`org_chart_query_plans`, an ignored test in `crates/server/tests/org_chart.rs`; run it with `--ignored --nocapture`). Measured on the Mac (debug build, Postgres 19, warm cache), and again with the devtools SQL tool on a scratch database (`markab_scratch`) that a local server filled with the same 3,000 sample people (top 1.0 ms, reports 0.17 ms, chain 0.15 ms):

| Query | Plan | Execution |
|---|---|---|
| The top (100) | one pass over `users` (hash anti-join against active managers), sorted on whether each person has an active report (one probe of `users_manager_idx` each), then counts through the same index for the rows returned only, after the limit | 1.1 ms |
| The CEO's reports (100) | `users_manager_idx`, then a count per report through the same index | 0.07 ms |
| The chain of the deepest person (7 levels) | recursive walk up `users_pkey`, carrying the columns it returns; counts through `users_manager_idx` | 0.07 ms |

Each request took about 13 ms end to end in the debug build, most of it the session check. No index is missing: the top must look at everyone (anyone's manager could have been deactivated), and at 3,000 people that's under a millisecond; at 30,000 it would be about 10 ms.

## Test plan

**Server** (`crates/server/tests/org_chart.rs`, `#[sqlx::test]` over HTTP)
- The top: people without a manager and people whose manager is deactivated; managers first, then by name; deactivated people never appear; report counts count active reports only.
- Reports: by name, with counts; a deactivated or unknown person is 404; a malformed ID is 404.
- Pagination: pages without repeats or gaps, at the top and under a person; managers first at the top however it's paged (1, 2, 3 and 200 at a time); bad `limit` and `cursor` are 422; a cursor from one list is refused by another.
- Chain: from the top down to the person; stops at a deactivated manager; a reporting loop ends the chain before repeating anyone, and listing reports inside a loop still answers.
- Needs a session: 401 without one.
- The whole sample organisation (300 people): walking the chart from the top reaches every active person exactly once, each manager's count matches their reports, and every chain ends at the top.
- Performance (ignored, run by hand): 3,000 sample people, query plans and timings.
- `policy::can_see_org_chart` unit test; the OpenAPI drift test.

**Web** (Vitest and Testing Library, mocked API)
- Pure: tree model from the loaded levels (path keys, "Show more" with what's shown and the total, loading and error rows, the focus chain placed in every level however far down its pages, branches in view), and both layouts (no overlaps, reading order, sizes, connectors, measured heights; the list at 288, 358 and 700px at scales 1 and 1.25, never wider than it has, cards between the minimum and the usual width, the indent shrinking for deep trees).
- The page: the tabs and their addresses; the chart's first level; a branch opening and closing with Right and Left, and with the reports button; Up and Down, Home and End; levels, positions and open state exposed; Enter opens the profile; "Show more" in a level, labelled with the total; type-ahead skipping "Show more"; nothing loading under a closed branch; load errors with "Try again"; the flat-organisation note, also when the top has more pages; the list fitting a narrow screen, cards growing with their text, and the initials leaving and coming back without flip-flopping (with a stand-in `ResizeObserver`).
- The profile's "Show in org chart" link; arriving with `focus`: the chain opened, the person focused, a person past the first page at two levels placed and focused (and their empty branch not asked for), scrolled to only once their levels have arrived (with the responses held back) and followed while the chart settles until a key is pressed, a person whose levels arrive without them, and a person who isn't found.

**Mobile** (Vitest)
- API calls and parsing (malformed entries dropped, malformed pages refused).
- The drill-down model: the chain above a person (breadcrumbs), what a row does (drill down or open the profile), its labels and hints, and paging.
