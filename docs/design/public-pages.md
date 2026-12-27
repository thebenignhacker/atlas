# Atlas public pages: a design plan made from the readers

This is a plan. It changes no page, no component and no style. It says who reads the public
pages, what each reader needs first, how each page is reached today, three ways the whole
could go, the one recommended, and the slices that would build it.

**What it was made from.** Three things, all read on 26 December 2026: the code on main; the
file `public-snapshot.json` on main; and a production build of main, served on the machine
where the plan was written, with each page fetched once as HTML. No deployed site was read.
No browser was used, so "first" below means the order of the text in the served HTML, not a
measured screen. Every number comes from one of the three. A number that depends on the day
of the visit says so.

**The file is older than three things the build does.** The file was built on 2026-08-28,
120 days before the day of reading. The build on main publishes one row per repository,
writes null in `repos[].branch`, and writes `summaryDates{}`, the date of each summary that
has one (`lib/snapshot.ts`). The file holds 53 rows for 39 repositories, a value in
`repos[].branch` on all 53 rows, and no `summaryDates`. A repository is counted as the build
counts it, by `repos[].owner` and `repos[].repoName` compared in lower case: two rows of the
file give one name in two letter cases, and they are one repository. The numbers in this
plan are the file's. A rebuilt file changes them, and the counts then have to be read again.
It does not change the list of fields, which is the build's.

**How it is checked.** `test/docs/public-pages-plan.test.ts` holds the inventory to the tree:
every page named here is a page under `app/`, every page under `app/` has a row here, every
snapshot field named here is a field the build on main writes, every field the build writes
has a row here, and every file named by its path exists. The test reads the build's fields
from a file it builds itself out of invented rows, not from `public-snapshot.json`: that file
is data, and rebuilding it must not fail a test of this plan. The test reads
`public-snapshot.json` as well and prints the rows it does not hold and the fields it holds
that have no row; on the day of reading the first list was `summaryDates{}` and the second
was empty. Three statements about the pages are read out of their code by the same test: the
column "File unreadable" of the page table, the paragraph on the menu's current item, and
the labels of item 12 under "What a page says that the file does not hold". The same test
counts the rows of `public-snapshot.json` and the repositories they stand for, as the build
groups them, and holds the two places that give the count to it for as long as the file is
the build of 2026-08-28. A file built later is printed beside the plan's numbers and fails
nothing. A page is written by its address (`/repo/[slug]`), a field by its path from the top
of the file, where `[]` is "each item of this array" and `{}` is "each key of this map". The
reserved-word check in `test/content/internal-words.test.ts` reads this file like every other
tracked file.

**Not in this plan.** Any page that shows work in progress live. Such a view, if there is one,
is its own page somewhere else, and the menu has room for one link out to it.

## Inventory

### Pages

The site has five pages and one page for an unknown address. The readers in the third column
are the four of the Audiences section. "File unreadable" names the file whose words the
reader sees when `public-snapshot.json` is absent, is not JSON or has another shape, as the
page's own code decides it. The last column points into the numbered list under "What a page
says that the file does not hold".

| Address | File | Reader | What the served HTML puts first | File unreadable | Says more |
|---|---|---|---|---|---|
| `/` | `app/page.tsx` | newcomer, developer, publisher | The title "Portfolio", a subtitle, the line "data through 4mo ago (2026-08-27) · built 4mo ago (2026-08-28)", the sample notice, three figures (53 Repos, 53 Public, 3 Need attention), the filters | `components/EmptyState.tsx` | 1, 6, 7, 11 |
| `/repo/[slug]` | `app/repo/[slug]/page.tsx` | developer | A link back, the repository's name, its group, a link to its source, its description, eight facts, the recent commits. No date of the data and no sample notice | `app/not-found.tsx` | 3, 4, 11 |
| `/activity` | `app/activity/page.tsx` | publisher; newcomer in part | The title, a subtitle, the data line, the sample notice, a repository filter, the count "0 commits in the last 13 weeks" | `components/EmptyState.tsx` | 1, 5, 8, 11 |
| `/context` | `app/context/page.tsx` | newcomer in part; agent through the file | The title, a subtitle, the data line, the sample notice, the figure "1 stale fact flagged" | `components/EmptyState.tsx` | 1, 2, 8, 11 |
| `/usage` | `app/usage/page.tsx` | no reader | The title, a subtitle, the data line, the sample notice, six figures | `components/EmptyState.tsx` | 8, 9, 11, 12 |
| any unknown address | `app/not-found.tsx` | whoever follows a dead link | "Page not found", one sentence, a link to the home page | does not read the file | 10 |

### Snapshot fields

The file has 9 top-level keys and 116 fields. The build on main writes a tenth key,
`summaryDates`, so the table has 117 rows: one for each field the build writes. "Shown on"
names the pages that print the field or act on it, from the file as it stands. "no page"
means none does; where the code would print a value that the file does not hold, the note
says so. "no reader" means none of the four readers is served by it as it stands in the file.
A field marked "agent" alone answers that reader's question and no other reader's.

| Field | Shown on | Reader | Note |
|---|---|---|---|
| `generatedAt` | `/`, `/activity`, `/context`, `/usage` | publisher, agent | The "built" age in each header. `/repo/[slug]` does not show it |
| `stats.lastScanAt` | no page | no reader |  |
| `stats.repoCount` | `/` | newcomer, agent | Counts rows: the 53 rows stand for 39 repositories (see the top of this plan) |
| `stats.todoCount` | no page | no reader | 0 in the file |
| `stats.activityCount` | no page | no reader | Repeats the length of `activity` |
| `stats.publicCount` | `/` | no reader | Equals `stats.repoCount`: every row is public |
| `stats.privateCount` | no page | no reader | 0 in the file |
| `stats.forkCount` | no page | no reader | 0 in the file |
| `stats.needsAttention` | `/` | publisher | The tile opens `/?attention=1#repos` |
| `stats.openP0` | no page | no reader | 0 in the file |
| `repos[].slug` | `/`, `/repo/[slug]`, `/activity` | developer, agent | The address of the repository's page |
| `repos[].name` | `/`, `/repo/[slug]`, `/activity` | newcomer, developer, agent | The directory's name; differs from `repos[].repoName` on 17 rows |
| `repos[].path` | `/repo/[slug]` | no reader | Empty on every row, so its line never shows |
| `repos[].groupName` | `/`, `/repo/[slug]` | newcomer, developer | 2 values; the pages call it org, organisation and workspace |
| `repos[].remoteUrl` | no page | no reader | null on every row |
| `repos[].owner` | `/repo/[slug]` | developer, agent | First half of the link to the source |
| `repos[].repoName` | `/repo/[slug]` | developer, agent | Second half of the link to the source |
| `repos[].branch` | `/repo/[slug]` | no reader | Set on every row of the file; the build on main writes null (`lib/snapshot.ts`) |
| `repos[].lastCommitAt` | `/`, `/repo/[slug]` | newcomer, developer, agent | Shown as an age ("4mo ago"), never as a date |
| `repos[].lastCommitSha` | no page | no reader | null on every row |
| `repos[].lastCommitMsg` | `/` | newcomer | Only on the card of a row with no description (1 row) |
| `repos[].commitCount30d` | `/`, `/repo/[slug]` | developer, agent | The 30 days end at the scan, not at the visit |
| `repos[].dirty` | `/repo/[slug]` | no reader | 0 on every row; the page prints it as "Working tree: clean" |
| `repos[].ahead` | no page | no reader | 0 on every row |
| `repos[].behind` | no page | no reader | 0 on every row |
| `repos[].visibility` | `/`, `/repo/[slug]` | no reader | "public" on every row |
| `repos[].isFork` | `/`, `/repo/[slug]` | no reader | 0 on every row |
| `repos[].isArchived` | `/` | developer, agent | 1 row; the home page files it under "Archived", its own page does not say it |
| `repos[].language` | `/`, `/repo/[slug]` | developer, agent | null on 9 rows |
| `repos[].stars` | `/`, `/repo/[slug]` | developer, agent |  |
| `repos[].openIssues` | `/repo/[slug]` | developer, agent |  |
| `repos[].openPrs` | `/`, `/repo/[slug]` | developer, agent |  |
| `repos[].defaultBranch` | `/repo/[slug]` | developer, agent | Shown only where `repos[].branch` is null, which is on no row of the file |
| `repos[].pushedAt` | no page | agent | A date of the source host's; no page shows it |
| `repos[].description` | `/`, `/repo/[slug]` | newcomer, developer, agent | Also the repository page's meta description |
| `repos[].scannedAt` | no page | no reader | One value on every row |
| `repos[].signals.staleness` | no page | no reader | Replaced at read time by a value measured against the day of the visit (`lib/signals.ts`) |
| `repos[].signals.daysSinceCommit` | no page | no reader | Replaced at read time, as above |
| `repos[].signals.attention[]` | `/`, `/repo/[slug]` | publisher | Only "N open PR(s)" can appear: the build clears the other inputs |
| `repos[].openTodos` | `/` | no reader | 0 on every row |
| `activity[].id` | no page | agent | A key; not shown |
| `activity[].repoSlug` | `/activity`, `/repo/[slug]` | developer, agent | `/activity` shows the repository's name as text, not as a link |
| `activity[].type` | `/activity` | no reader | "commit" on every row, so the "By type" chart has one slice |
| `activity[].title` | `/activity`, `/repo/[slug]` | developer, agent | The first line of a commit |
| `activity[].ts` | `/activity`, `/repo/[slug]` | developer, agent | Shown as an age |
| `activity[].meta` | no page | no reader | A string that holds JSON |
| `activity[].scannedAt` | no page | no reader | One value on every row |
| `summaries{}` | no page | no reader | 1 entry. `/repo/[slug]` shows a summary only with its date (`lib/ai/summary-presentation.ts`), and the file holds no date |
| `summaryDates{}` | no page | no reader | Not in the file: the build on main writes it (`lib/snapshot.ts`), and the file was built before it did. Where it holds the date of a summary, `/repo/[slug]` shows that summary under "AI-generated" and the date |
| `contextCards[].id` | `/context` | agent | Printed inside a re-verify command |
| `contextCards[].project` | `/context` | newcomer, agent | Text, not a link |
| `contextCards[].repoSlug` | no page | no reader | null on the one card |
| `contextCards[].subject` | `/context` | newcomer, agent |  |
| `contextCards[].claim` | `/context` | newcomer, agent |  |
| `contextCards[].detail` | no page | no reader | null on the one card; shown when set |
| `contextCards[].provenance[]` | no page | no reader | Empty on the one card; shown when filled |
| `contextCards[].verifyCommand` | no page | no reader | null on the one card; shown when set |
| `contextCards[].verifyResult` | no page | agent |  |
| `contextCards[].verifyCheckedAt` | no page | no reader | null on the one card |
| `contextCards[].confidence` | no page | agent |  |
| `contextCards[].derivedAt` | no page | no reader |  |
| `contextCards[].lastVerifiedAt` | `/context` | newcomer, agent | Shown as an age ("verified 7 months ago") |
| `contextCards[].staleAfterDays` | no page | no reader | null on the one card |
| `contextCards[].freshness` | `/context` | newcomer, agent | The card's state: fresh, drifted, expired, stale or unverified |
| `contextCards[].driftedPaths[]` | no page | no reader | Empty on the one card; shown when filled |
| `contextCards[].tags[]` | `/context` | agent |  |
| `contextCards[].links[]` | no page | no reader | Empty on the one card |
| `contextCards[].status` | no page | agent |  |
| `contextCards[].supersededBy` | no page | no reader | null on the one card |
| `contextCards[].visibility` | no page | no reader | "public" on the one card |
| `contextCards[].sensitive` | no page | no reader | false on the one card; a badge shows when true |
| `contextCards[].originSessionId` | no page | no reader | null on the one card |
| `contextCards[].createdAt` | no page | no reader |  |
| `contextCards[].updatedAt` | no page | agent |  |
| `contextMetrics.totalCards` | no page | no reader |  |
| `contextMetrics.activeCards` | `/context` | newcomer, agent |  |
| `contextMetrics.staleCaught` | `/context` | newcomer | The largest figure on the page |
| `contextMetrics.freshness.fresh` | `/context` | newcomer, agent |  |
| `contextMetrics.freshness.drifted` | `/context` | newcomer, agent |  |
| `contextMetrics.freshness.expired` | `/context` | newcomer, agent |  |
| `contextMetrics.freshness.stale` | `/context` | newcomer, agent |  |
| `contextMetrics.freshness.unverified` | `/context` | newcomer, agent |  |
| `contextMetrics.tokensSavedEstimate` | no page | no reader | 0 in the file; the page says it is left out |
| `contextMetrics.reads` | no page | no reader | 0 in the file; the page says it is left out |
| `usage.generatedAt` | no page | no reader | The time of the build; its day is the last of the 30 days of `usage.spark[]` |
| `usage.totals.events` | `/usage` | no reader |  |
| `usage.totals.features` | `/usage` | no reader |  |
| `usage.totals.sessions` | `/usage` | no reader |  |
| `usage.totals.activeDays` | `/usage` | no reader |  |
| `usage.totals.workflowsRun` | `/usage` | no reader |  |
| `usage.spark[]` | `/usage` | no reader | 30 daily counts. The 30 days end on the day of the build, not of the visit; the chart calls the last one `today` |
| `usage.byCategory[].category` | `/usage` | no reader |  |
| `usage.byCategory[].count` | `/usage` | no reader |  |
| `usage.features[].feature` | no page | no reader | A key; not shown |
| `usage.features[].category` | `/usage` | no reader |  |
| `usage.features[].displayName` | `/usage` | no reader |  |
| `usage.features[].description` | `/usage` | no reader | null on 16 of 57 rows |
| `usage.features[].whenToUse` | `/usage` | no reader | Shown for the 3 rows marked underused |
| `usage.features[].count` | `/usage` | no reader |  |
| `usage.features[].firstUsed` | no page | no reader |  |
| `usage.features[].lastUsed` | `/usage` | no reader | Shown as an age |
| `usage.features[].spark[]` | `/usage` | no reader |  |
| `usage.features[].underused` | `/usage` | no reader | 3 rows; the page calls them what "the playbook flags" |
| `usage.projects[].project` | `/usage` | no reader | 3 buckets, one of them "other" |
| `usage.projects[].count` | `/usage` | no reader |  |
| `usage.routines[].steps[]` | `/usage` | no reader |  |
| `usage.routines[].support` | `/usage` | no reader |  |
| `usage.routines[].occurrences` | `/usage` | no reader |  |
| `usage.routines[].lastSeen` | `/usage` | no reader | Shown as an age |
| `usage.routines[].kind` | `/usage` | no reader |  |
| `usage.routines[].scaffold` | `/usage` | no reader |  |
| `freshness{}.dataAt` | `/`, `/activity`, `/context`, `/usage` | newcomer, publisher, agent | "data through" in the header, and the date in the sample notice |
| `freshness{}.collectedAt` | `/`, `/activity`, `/context`, `/usage` | publisher, agent | Sets the tone of the header's dot |
| `freshness{}.builtAt` | no page | no reader | Repeats `generatedAt` in all four sections |
| `freshness{}.status` | `/`, `/activity`, `/context`, `/usage` | publisher, agent | "ok" in all four sections |
| `freshness{}.count` | no page | agent |  |
| `freshness{}.note` | `/`, `/activity`, `/context`, `/usage` | publisher | null in all four sections; shown only in a hover title |

Of the file's 116 fields, 69 have no reader and 44 are shown on no page. The row of
`summaryDates{}` is the 117th, for a field the file does not hold. The
27 fields under `usage` have no reader because their page has none. The map
`freshness` has four keys, one per section: `freshness.repos`, `freshness.activity`,
`freshness.context` and `freshness.usage`. The map `summaries` is keyed by `repos[].slug`.
The 833 rows of `activity` run from 2026-07-15 to 2026-08-27 (UTC days).

`lib/public-artefact.ts` checks the top-level keys and their kinds and nothing below them:
nine keys it requires, and `summaryDates`, which it takes when the file carries it. So this
table, not the loader, is the only list of the fields.

### What a page says that the file does not hold

1. **"You".** Three subtitles speak to the reader as the owner of the work: "Every project
   you're building, at a glance." on `/`, "Where your energy went, across every repo." on
   `/activity`, "Verified facts about your projects…" on `/context`. The file holds the
   publisher's repositories, not the visitor's.
2. **Sources and a re-check command.** The subtitle of `/context` says each fact is "pinned to
   its sources and a re-check command". The one card in the file has an empty
   `contextCards[].provenance[]` and a null `contextCards[].verifyCommand`. The page then
   prints a re-verify row built from `contextCards[].id`, a command for a store the visitor
   does not have. The panel above it says the figure is "Counted from the event log"; the file
   holds the figure, not the log. The same panel describes "the owner's view"; no page of the
   site draws that view (`app/context/page.tsx` always asks for the public one).
3. **"Working tree: clean".** `/repo/[slug]` prints this for every repository. It comes from
   `repos[].dirty`, which the build sets to 0 on every row (`lib/snapshot.ts`), so it is a
   cleared value shown as a measured one.
4. **"Branch".** `/repo/[slug]` shows `repos[].branch` where it is set, which is on every row
   of the file. The build on main writes null there, so the tile shows what a rebuilt file
   would not hold.
5. **"0 commits in the last 13 weeks".** `/activity` counts back from the day of the visit. On
   the day of reading it printed 0, and a heat map with no commit in it, above a list that
   said "60 of 833 shown".
6. **"Health".** The home page's chart measures each repository against the day of the visit
   (`lib/signals.ts`). On the day of reading it showed "Dormant 53". The file's own
   `repos[].signals.staleness` holds five different values; no page shows them.
7. **"Visibility: public / private".** The home page's chart can only show "Public" and
   "Archived" (52 and 1 on the day of reading), because `repos[].visibility` is "public" on
   every row.
8. **The sample notice.** The same notice is on four pages. It says "every repository reads as
   stale or dormant" and "Each repository's GitHub link shows its current state". `/context`
   and `/usage` show no repository, and none of `/activity`, `/context` and `/usage` links a
   repository it names to its source.
9. **"The playbook" and "you could automate".** `/usage` says its three recommended features
   are what "the playbook flags"; the file holds a true or false in
   `usage.features[].underused` and no playbook. The headings "Routines you could automate"
   and "Recommended, but rarely used" advise the person whose sessions were counted.
10. **The site's description.** `app/layout.tsx` describes the site as "A local-first command
    center for builders shipping many projects with LLM coding tools." It is the description
    served with the not-found page and, by `lib/repo-metadata.ts`, with the page of a
    repository whose row has no description (1 row). The pages read one published file; the
    sentence describes the command-line side.
11. **"No data yet" and "Page not found".** When the file cannot be read, `/`, `/activity`,
    `/context` and `/usage` show `components/EmptyState.tsx`: "Atlas hasn't scanned your
    workspace", with the commands `npm run setup-db` and `npm run scan`. Neither writes the
    file; `npm run snapshot` does. `/repo/[slug]` shows the not-found page instead
    (`app/not-found.tsx`): "This page or repository does not exist in this portfolio", said
    of a repository the code could not look up.
12. **"today" on the chart of `/usage`.** `/usage` draws the 30 daily counts of
    `usage.spark[]` as the chart "Activity", and `components/UsageCharts.tsx` labels the last
    count `today` and the count N days before it `-Nd`. The 30 days end on the day of the
    build (`lib/usage/rollup.ts`), not on the day of the visit. The file holds that day in
    `usage.generatedAt`: the day it was built, 120 days before the day of reading. The labels
    are read from the code: the chart is drawn in the browser, and no browser was used.

### What the file holds that no page says

- `summaries{}` holds one summary. No page shows it, because the file holds no date for it.
  A rebuilt file carries `summaryDates{}`, and `/repo/[slug]` then shows each summary that
  has a date.
- `repos[].isArchived` is 1 on one row. The home page files that row under "Archived"; the
  repository's own page does not say it.
- `repos[].pushedAt` is the one date in a row that comes from the source host. No page shows
  it.
- `generatedAt` and `freshness{}.dataAt` reach four pages and not `/repo/[slug]`, the page
  where a reader judges one project.

## Audiences

Four readers, each from what the repository itself says or does.

**The newcomer from a link.** The README links a "Website" above its first paragraph, and the
wide menu ends with "public demo · built with Atlas", so the site expects visitors who have
not run the tools. They arrive asking: what is this, and whose work is it? On the first screen
they must have one sentence that says what the site is and whose repositories it shows, how
many, as of which date, and one next step. They leave when the first words are addressed to
someone else ("Every project you're building"), when the first thing after the title is a
warning that everything reads as stale, or when no line says what "Portfolio", "Context" and
"Usage" are. The link that explains the site is in the menu's foot and is hidden below 768 px.

**The developer deciding whether to trust one project.** `/repo/[slug]` exists for this
reader: it shows one repository's description, last commit, stars, open issues, open pull
requests and a link to its source, and the README's first item under "What you get" ends
"Each card opens a page for its repo." They arrive asking: is this project alive and looked
after, and where is its source? On the first screen they must have the name, what the project
is, the link to its source, the date of its last commit and the date the facts were
collected. They leave when a fact has no date (an open-issue count collected 120 days
earlier is printed with no date beside it), when a state on the page was not measured
("Working tree: clean"), or when an archived project is not marked as one.

**The agent that reads by program.** The repository is built around readers that are programs:
`scripts/check-pages.ts` walks the served pages; the cards of `bin/atlas-context.ts` are read
"at the start of a session instead of re-reading the repo" (`docs/CONTEXT_STORE.md`); and the
README is addressed to the person who runs "any agent across dozens of repos". The file is JSON at
the root of the repository. This reader arrives asking: which repositories are here, in what
state, as of when, and where is the source of each? Its first screen is its first response:
one address that returns every repository with its state and its dates, in a shape that is
written down. It gives up when the list is behind a click, when a date is only an age ("4mo
ago"), or when it has to read the framework's page data to find the rest.
`scripts/check-pages.ts` does exactly that last thing today, and its own comment says a slug
cut in two is missed.

**The publisher.** The README's "Public demo" steps and `docs/testing/release-smoke.md` are
written for the person who runs `npm run snapshot` and commits the file. They arrive asking:
what exactly is public now, and is it current? On the first screen they must have the date of
the data, the date of the build and the counts. Nothing on the four menu pages turns this
reader away: those pages were written for them, and the header of each answers the question.
`/repo/[slug]` has no such header.

### First screen, reader by reader

| Reader | Must have first | Page that meets it today |
|---|---|---|
| Newcomer from a link | One sentence: what the site is, whose repositories, how many, as of which date; one next step | none today |
| Developer deciding on one project | Name, description, link to the source, date of the last commit, date the facts were collected | `/repo/[slug]` for the first three; it gives ages, not dates, and for the date of collection: none today |
| Agent reading by program | One address that returns every repository with its state and dates, in a written shape | none today |
| Publisher | Date of the data, date of the build, the counts | `/`, `/activity`, `/context`, `/usage` |

### Pages with no reader, readers with no page

- `/usage` has no reader among the four. Its advice is for the person whose sessions were
  counted, and its empty state tells that person which command to run.
- `/context` has a reader only in part: it holds one card, whose sources and command the
  build strips, so it shows a newcomer what a card is and gives no reader a fact to act on.
- The newcomer has no page: no page says what the site is.
- The agent has no page and no address: the site serves nothing made for a program.

### The agent reader: what is offered by program

Today, from a served page: HTML made on the server for each of the five pages, with one `h1`,
a title of its own, and the menu in one `nav` element. The four menu pages have a description
of their own, and so has the page of a repository whose row has one; the others are served
the site's (item 10 above). The home page's HTML links 13 of
the 53 repository pages: the two most recently active groups are open, twelve cards at most
each, and the rest sits behind "Show more" and a closed "Archived" section. The other slugs
are only in the page data written for the browser. Ages are relative text; the exact instants
are in a hover title in the header. The served home page holds no `rel="alternate"`, no
`rel="canonical"` and no structured data. A request for `sitemap.xml`, for `robots.txt` and
for `public-snapshot.json` at the root of the site each answered 404. An unknown repository
address answered 404 with a body that holds neither the `main` nor the `nav` element.

Today, from the repository: `public-snapshot.json` at the root, one JSON object, with
`generatedAt` and `freshness{}` for the dates, `repos[].owner` and `repos[].repoName` for the
address of each source, and the field table above for the rest.

Wanted (slices 2, 3, 10 and 11): dates written as dates; every repository linked in the
served HTML of `/`; one link on every page to the file; one page that lists the fields.

The one sentence a person reads that says the same thing, for the foot of every page:

> Everything on these pages comes from one file, public-snapshot.json, built on (the date in
> `generatedAt`). A program can read the same file, and the Data page says what each field
> means.

## Layout

How a reader gets to each page today. The menu is `components/Sidebar.tsx`. From 768 px it is
a 15rem column: the mark and the word "Atlas", four items with icon and label, and at the
foot the link "public demo · built with Atlas" to the repository. Below 768 px it is a 4rem
rail: the mark without the word, the four items as an icon over a 10 px label, and no foot,
so no link on a narrow screen says what the site is. No page has a contents list.

**The current item.** `components/Sidebar.tsx` gives the current item three colours at every
width: a background (`bg-surface-2`), the colour of its label (`text-text`) and the colour of
its icon (`text-clay`). It also draws a bar at the item's left edge, 3 px wide and 1.25rem
high, with the classes
`absolute left-0 top-1/2 hidden h-5 w-[3px] -translate-y-1/2 rounded-full bg-clay md:block`:
hidden below 768 px, drawn from 768 px. So on the narrow rail the current item differs from
the others by colour alone, and on the wide menu by colour and the bar. The menu sets no
`aria-current`. "Portfolio" is current only at `/`, and each other item where the address
begins with its own, so on `/repo/[slug]` no item is current.

| Page | Menu, wide | Menu, narrow | From the home page | Contents list | Related pages |
|---|---|---|---|---|---|
| `/` | "Portfolio" and the mark | "Portfolio" and the mark | the tile "Need attention" opens `/?attention=1#repos` | none | the back link on every repository page; the link on the not-found page |
| `/context` | "Context" | "Context" | no link | none | none |
| `/usage` | "Usage" | "Usage" | no link | none | none |
| `/activity` | "Activity" | "Activity" | no link | none | none |
| `/repo/[slug]` | no | no | one card per repository that is drawn: 13 of 53 in the served HTML, the rest after "Show more" or after opening a section | none | none: `/activity` and `/context` name a repository as text |
| the not-found page | no | no | no | none | reached by any unknown address |

**Unreachable.** The site has no site map, so no page leans on one. For a person in a browser
with scripts running, no page is unreachable. For a reader without scripts, 40 of the 53
repository pages are: neither `/` nor `/?attention=1#repos` links them in its served HTML.
Three pages (`/context`, `/usage`, `/activity`) have the menu as their only way in.

## Design system

Rules that a test can hold. "Today" is measured from `app/` and `components/`.

| Rule | Today | Test |
|---|---|---|
| Type has six sizes: 12, 14, 16, 18, 24 and 40 px. No text is under 12 px | 21 size classes; six of them are under 12 px and are used 47 times; the smallest is 9 px | A scan of the class names fails on a size outside the six |
| Text under 24 px has a contrast of at least 4.5 to 1 on its surface; larger text and marks that carry meaning, 3 to 1 | Computed with the WCAG 2 formula from the tokens in `app/globals.css`, on the card surface: text 16.64, fresh 6.22, muted 5.80, stale 5.00, teal 4.93, recent 4.14, clay 4.08, amber and aging 3.71, faint and dormant 3.05. Those under 4.5 colour text under 24 px today | A unit test reads the tokens and computes each pair a table allows |
| Spacing comes from one scale: 4, 8, 12, 16, 24, 32 and 48 px. Page gutter 20 px below 768 px and 32 px from it; card padding 16 px; gap between cards 12 px | All five pages use that gutter. Card padding and gaps vary: 16 px and 12 px on `/` and `/usage`, 14 px and 10 px on the cards of `/context`. Other values were not counted | A scan fails on a spacing value outside the scale |
| Every control shows keyboard focus with a 2 px outline, never by a colour change alone | The search box and the selects remove the outline and change their border colour | A render test finds the outline class on every input, select, button and link |
| The current page's menu item carries `aria-current="page"` | The served home page holds no `aria-current` | The menu test of `test/content/nav-labels.test.ts`, extended |
| A header that opens and closes a section carries `aria-expanded`; a switch carries `aria-pressed` | The "At a glance" button and the two switches do; the group headers and the "Archived" header in `components/PortfolioView.tsx` do not | A render test |
| Each page has four data states, each with its own words: filled, empty, old, unreadable | Old is the sample notice, in one wording for four pages. Unreadable shows `components/EmptyState.tsx` on four pages, which names two commands that do not write the file, and the not-found page on `/repo/[slug]` | A test per page and state, with the clock passed in |
| A date that a judgement rests on is written as a date; its age may follow it | `/repo/[slug]` gives ages only | A render test with a fixed clock |
| Movement stops under `prefers-reduced-motion: reduce` | `app/globals.css` holds no such rule; cards fade in and lift on hover | A test reads the rule out of the style sheet |

One way to write each term, in the words a reader sees:

| Meaning | Write | Not | Today |
|---|---|---|---|
| A project's code and history | repository | repo, repos | "Search repos…" under the label "Search repositories"; "53 of 53 repos"; "All repos" |
| The grouping in `repos[].groupName` | group | org, organisation, workspace | "All orgs", "Filter by organisation", "Group by org", "By workspace" |
| A repository with an open item | needs attention | need attention, flagged | "Need attention" on the tile, "Needs attention" on the switch, "flagged" on a group |
| How long since a repository's last commit | last commit, with its date | health, freshness, stale, dormant | "Health" on the chart, "Any freshness" on the filter, "Stale" and "Dormant" among its options |
| The state of a context card | freshness: fresh, drifted, expired, stale, unverified | the same words for a repository or a page | "stale" is a card's state, a repository's state and half of "stale facts caught" |
| The file the pages read | snapshot | sample, build, artifact | "Frozen sample: this build shows…" |

## Three directions

**Map first.** The home page is a picture of the whole: every repository a tile, grouped,
coloured by how recently it moved, with the charts beside it. It is what the home page is
now, drawn on purpose. Cost: the picture is only as true as the file is new; on the day of
reading every tile was the same colour, "Dormant 53". Most of it is drawn by script, so a
program sees 13 links. It keeps the largest component of the site. Serves best: the
publisher, and the newcomer on a day the file is new.

**List first.** The home page is one sentence and then a plain list, made on the server, of
every repository: name, one line of description, the date of its last commit, stars, open
issues, a link to its page. Sorting and filtering act on the list; the charts sit under it.
Cost: less to look at on arrival; a long page; the charts lose the first screen. It adds the
least and removes the most. Serves best: the developer, who finds a project by name, and the
agent, for whom every repository is one link in the HTML.

**Question first.** The home page opens with the readers' questions as its ways in: what is
this, is a given project alive, how does a program read it. Each answers in place or leads to
one page. Cost: the most new words to write and to keep true; a search that works without
script needs the server; a first screen that says much and shows little. Serves best: the
newcomer.

**Recommended: list first.** It is the only one of the three that stays true when the file is
old, because it states dates and leaves the judging to the reader. It serves the developer
and the agent with the same markup, and the newcomer with one sentence above the list. It
can be proved by program: the number of repository links in the served HTML equals the
number of rows in the file. It is also the smallest to build.

## Slices

Smallest first. Each is one task, and each names its proof.

1. **The subtitles and the site's description speak to the visitor.** Words only. Proof: a
   test reads each page's subtitle and the description in `app/layout.tsx` and fails on
   "you" and "your".
2. **The repository page states its dates.** The data line and the sample notice come to
   `/repo/[slug]`; the last commit and each commit row are written as dates; an archived
   repository says so; the "Working tree" tile goes; "Branch" shows
   `repos[].defaultBranch`. Proof: a render test over a synthetic row with a fixed clock.
3. **The home page lists every repository in its served HTML.** The list of the recommended
   direction; the charts move under it. Proof: a render test with N synthetic rows finds N
   repository links; `scripts/check-pages.ts` on a local build reports every repository as
   linked and none as found in the page data.
4. **One sentence on the home page says what the site is.** Made only from the file: the
   count, the groups, the date of the data; with a link to the README that shows at every
   width. Proof: a render test finds the count and the date of a synthetic file, and the link
   without a class that hides it on a narrow screen.
5. **Ways between pages.** A repository's name on `/activity`, and a card's project on
   `/context` where `contextCards[].repoSlug` is set, link to the repository's page; that
   page links to its events on `/activity`; the menu's current item carries
   `aria-current="page"`; an unknown repository address is served with the menu in its HTML.
   Proof: a render test per link, and a check of the served body for the unknown address.
6. **Notices that fit their page.** The sample notice names what its own page shows;
   `/activity` counts its 13 weeks back from the newest event when the file is old, and says
   so; the unreadable state names the command that writes the file, and `/repo/[slug]` shows
   that state, not "Page not found", when the file cannot be read. Proof: unit tests with
   the clock passed in, and a test of each page with no file to read.
7. **One spelling for each term.** The table above. Proof: a scan of the pages' strings, read
   the way `test/content/em-dash.test.ts` reads them, fails on a word in the "Not" column.
8. **The type scale and the contrast rule.** Proof: the two tests named in the table.
9. **Focus, states and movement.** Proof: the render tests and the style-sheet test named in
   the table.
10. **A Data page and a link to the file.** One page lists every field with its meaning, made
    from the field table of this plan and held to the file by the same test; every page's
    foot links to the file in the public repository and carries the sentence of the agent
    section. This adds a page, so the closed list in `test/public/site-pages.test.ts` grows by
    one on purpose. Proof: the field test, and a render test for the link and the sentence.
11. **The site serves the file and a site map itself.** This adds routes, which the same
    closed list does not allow today. Proof: the route returns what `lib/public-artefact.ts`
    returns and nothing else; the planted-row check of the snapshot build still passes.

Four things wait on the owner, and are not slices: whether `/usage` stays, since it has no
reader; whether `/context` stays a page or becomes part of the explanation of the site;
slice 11; and a rebuild of the file, which is older than three things the build does and
whose numbers this plan carries.
