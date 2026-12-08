# Atlas

[![CI](https://github.com/thebenignhacker/atlas/actions/workflows/ci.yml/badge.svg)](https://github.com/thebenignhacker/atlas/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[Website](https://atlas-opena2a.vercel.app)

A portfolio site built from one published snapshot file, with command-line tools that scan
local repositories and keep a context store.

If you run Claude Code, Cursor, Copilot, or any agent across dozens of repos, you lose
the mental map every time you start a fresh session. Atlas rebuilds it in two parts.
Command-line tools scan your repositories and todo files into a SQLite database on your
machine and keep a store of verified facts about each project. A site shows the published
part of that data from one file, `public-snapshot.json`: every published repository as a
card, what moved, and what is going stale.

```bash
git clone https://github.com/thebenignhacker/atlas.git
cd atlas
npm install
npm run dev                                        # open http://localhost:3000
```

That is the whole setup for the site. Every page reads the committed
`public-snapshot.json`, so it needs no database.

To build that file from your own repositories:

```bash
cp atlas.config.example.json atlas.config.json   # point it at your project roots
npm run setup-db && npm run scan                  # scan your repos + todos into the local database
npm run snapshot                                  # check, then write public-snapshot.json
```

## What you get

- **Portfolio map** — every published repo as a card: language, last-commit recency
  (color-coded), stars and open PRs. Search, filter, and sort across all of them. Each
  card opens a page for its repo.
- **Activity feed** — a cross-repo commit timeline and contribution heatmap, so you can
  see where your energy actually went.
- **Context Store** — verified facts about each project that flag themselves when they
  go stale, so you stop re-deriving "what's the status of X" every session. See below.
- **Usage** — which Claude Code features your work actually leans on, mined from your
  local session transcripts: per-feature counts and last-used, a 30-day activity trend,
  category and project breakdowns, and a prompt for high-leverage features you rarely
  reach for. It also mines recurring tool-sequences you repeat by hand and proposes a
  starting scaffold to automate each. Metadata only — tool names and timing, never
  commands or file contents.

## Context Store — stored context that can't quietly lie

Notes, indexes, and ledgers decay. An index says "last updated April"; a session trusts
it and acts on a fact that shipped weeks ago. Context that isn't trust-tagged is *worse*
than none — it misleads with confidence.

The Context Store fixes the part that actually matters: **freshness**. Each fact is a
small **card** pinned to the source files it came from (content-hashed) plus a one-line
re-check command. Read a project's cards at the start of a session instead of re-reading
the repo. When a card's sources change, it shows up flagged **re-verify** — it never
silently asserts something that has since become false.

`atlas-context` is the CLI declared in `package.json`; run it as `npm run context -- <cmd>`
from the repo, or `npm link` once to get the short command used below.

```bash
# write a fact when you verify it (the source files are hashed for you)
atlas-context add --project nanomind --subject "classifier version" \
  --claim "classifier published at 0.5.0" \
  --source nanomind/nanomind-models.json \
  --verify 'jq -e ".models[\"nanomind-security-classifier\"].huggingface.publishedVersion==\"0.5.0\"" nanomind/nanomind-models.json' \
  --stale-after 30

# read it back next session — in one call, not a repo re-read
atlas-context get --project nanomind
#  [FRESH]   classifier version  nanomind   classifier published at 0.5.0
#  [DRIFTED] training corpus     nanomind   re-verify: jq -e '...' nanomind-models.json
```

The dashboard's **Context** view turns this into a panel: the hero number is **stale
facts caught before they misled a session** (counted from an event log — measured, not
estimated), alongside a freshness-coverage gauge. `atlas-context metrics` also prints a
conservative tokens-saved estimate (labeled as an estimate, always). Cards default to
private and live in the gitignored database; only cards you explicitly mark public reach
the public demo, with their source paths and commands stripped. Full guide: [docs/CONTEXT_STORE.md](docs/CONTEXT_STORE.md).

## How it works

```
your filesystem + local git + GitHub API
        |   npm run scan
        v
   SQLite (data/atlas.db)        <- stays on your machine, git-ignored
        |   npm run snapshot
        v
   public-snapshot.json          <- the published file, written only when its check passes
        v
   Next.js site                  <- every page reads this file
```

`npm run scan` walks the roots in `atlas.config.json`, reads local git (last commit,
branch, dirty state, ahead/behind, recent commits), parses your todo markdown, and
enriches each repo with GitHub data (visibility, stars, forks, open PRs). Enrichment
also reads the repo's owner and name from GitHub, so a repo renamed or transferred
since you cloned it links to its new place and is checked against `publicOwners` by
its new owner, even while the clone's remote still names the old one. GitHub
enrichment uses `GITHUB_TOKEN` if set, otherwise falls back to the `gh` CLI, otherwise
skips cleanly. Re-run it anytime, or schedule it.

## Configuration

Edit `atlas.config.json` (copied from the example):

| Field | What it does |
|---|---|
| `scanRoots` | Directories to scan for git repos |
| `scanDepth` | How many levels deep to look for a `.git` folder |
| `todoDirs` | Directories holding your todo markdown files |
| `todoSkipDirs` | Directory names skipped while walking `todoDirs`, matched exactly at any depth, for folders that hold records rather than todos; empty skips nothing |
| `strategyDocs` | Markdown files whose `#strategy` checkbox lines `npm run snapshot:owner` reads into the owner snapshot |
| `github.user` / `github.orgs` | Your GitHub identity, used for enrichment |
| `exclude` | Directory names, or name prefixes such as `archive-`, skipped while walking `scanRoots` |
| `publicOwners` | GitHub owners allowed in the public snapshot, compared without regard to letter case; empty means every public repo |
| `sensitiveRepos` | Repo slugs that never enter the public snapshot, whatever their GitHub visibility |
| `publicUsageProjects` | Project names that may be named in the public usage view; the rest are bucketed as "other". Empty uses the built-in list `DEFAULT_PUBLIC_USAGE_PROJECTS` in `lib/usage/catalog-meta.ts` |
| `ai.enabled` | Turn the AI layer on or off (default: off) |
| `ai.provider` | `anthropic`, `openai`, or `ollama` |
| `ai.models.fast` / `ai.models.deep` | Model ids for short and long generations |
| `ai.optInRepos` / `ai.allowPrivate` | Which repos may have content sent to an LLM |

## The AI layer is optional and private by design

Atlas is fully usable with no API key. The modules under `lib/ai/` hold the AI layer. No
page and no npm script of this repository calls a provider. The layer's rules:

- **Pluggable** — Anthropic (default), OpenAI, or a local Ollama model.
- **Private by default** — only public (or explicitly opted-in) repos ever have content
  sent to a provider. Private repos are excluded unless you opt in.
- **Cheap** — results are cached by content hash, so re-scanning never re-spends tokens
  unless the underlying content changed.
- **Grounded** — AI output is built from measured facts, clearly marked as generated,
  and never mixed with your real git data.

`ai.enabled` and a key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`), from your environment or a
`.env` file, are read by `lib/ai/provider.ts` and by `npm run snapshot:owner`
(`.env.example` lists every variable Atlas reads, names only; copy it to `.env`).

## Scripts

| Command | What it does |
|---|---|
| `npm run setup-db` | Create the local SQLite schema |
| `npm run scan` | Scan your repos, todos, and session board into the database |
| `npm run scan:usage` | Mine Claude Code feature usage from local session transcripts |
| `npm run snapshot` | Generate the sanitized public snapshot (for a public demo) |
| `npm run snapshot:owner` | Generate the full owner snapshot, `owner-snapshot.json` (git-ignored; no page reads it) |
| `npm run context -- <cmd>` | The `atlas-context` CLI without `npm link` (see Context Store) |
| `npm run ingest:decision <card.md>` | Ingest one decision card incrementally, for a file-write hook to call; `npm run scan` reconciles anything it missed |
| `npm run dev` | Start the site in development (the pages show `public-snapshot.json`) |
| `npm run build` / `npm start` | Production build and serve, in public mode unless `ATLAS_MODE` selects another (see Deployment modes) |
| `npm test` / `npm run lint` / `npm run typecheck` | The checks CI runs, with `npm run build`, on every pull request and every push to `main` |

`npx tsx scripts/check-pages.ts <origin> --markers <file> --control <text>` reads the pages a
site serves and counts, on each, the hits of every marker and of a control value; the head
comment of `scripts/check-pages.ts` lists the options and the exit codes.

**Roadmap census** counts every unit Atlas tracks (one file per unit in
`<todoDir>/roadmap/*.md`), by status, across all `todoDirs`:

```
python3 scripts/roadmap-census.py --md --list in-progress
```

Statuses are the seven of `lib/roadmap-shared.ts` (todo, blocked, ready, in-progress,
in-review, done, retired). The census reads the `**Status:**` line and normalizes it with
ports of the field and status rules in `lib/roadmap.ts`, and a parity test runs both over
shared fixtures. A unit with no readable `**Status:**` field is `todo` (seeded, unvetted) and its spelling is
reported. Each configured todoDir has its own row. `--json` prints one line per unit for
tooling; `--config PATH` reads another config.

The census counts each tree at its `origin/main`, never at the working tree: it runs
`git fetch origin main` in every tree (`--no-fetch` reads the last fetched ref instead) and
reads the roadmap files with `git ls-tree` and `git cat-file`, so a checkout that is behind,
ahead or carrying drafts does not change the count. Every tree prints the sha it was read at,
how many commits its checkout is behind and ahead, and how many units on origin are missing
from the checkout. A tree whose `origin/main` does not resolve prints `unknown`, never 0, and
is left out of the totals.

## Deployment modes

Atlas runs in two modes from one codebase, selected by `ATLAS_MODE`. An unset or
unrecognised value selects public, the least privileged mode. `npm run dev` sets
`ATLAS_MODE=local`. `npm start` does not set it, so a production build serves the public
view. Every page reads `public-snapshot.json` in both modes, through
`lib/public-artefact.ts`.

- **Local (`ATLAS_MODE=local`):** the value `npm run dev` sets. The pages read the same
  file as in public mode; only the command-line tools open the SQLite database.
- **Public (default, `ATLAS_MODE=public`):** reads only `public-snapshot.json` and serves
  a sanitized, read-only view. Private repos, forks, local file paths, and todos are never
  present.

### Public demo

1. Choose which owners are public in `atlas.config.json` via `publicOwners`
   (empty means all public repos; list specific orgs/users to scope it).
2. Run `npm run snapshot`. It first proves its check on two synthetic stores, then writes
   `public-snapshot.json`, and aborts if any private data (your username, local paths,
   private or fork repo names) is detected.
3. Commit the result. The committed `public-snapshot.json` is the data source; no database
   is needed.

Re-run `npm run snapshot` whenever you want to refresh the public view.
When the committed snapshot is more than 30 days old, the Portfolio, Activity, Context and
Usage pages label themselves a frozen sample and state the date the data was collected;
re-run `npm run snapshot` and commit the result to clear it.

The interface has a light theme only, in every mode: `app/globals.css` sets
`color-scheme: light` and defines no dark palette, so a browser or system set to dark
shows the same light pages.

## Privacy

The SQLite database, your config, and `.env` are git-ignored. `public-snapshot.json` is the
file the pages read: `npm run snapshot` writes it, and only when its check finds no private
value. `npm run scan` calls GitHub for repo metadata, `scripts/roadmap-census.py` runs
`git fetch`, and `scripts/check-pages.ts` requests the origin it is given. No page and no
npm script calls an LLM provider.

## License

MIT
