# Release smoke test

Run this before a deploy or a tag, as a new user would: a fresh clone, no context,
real commands. Unit tests are necessary and not sufficient; this is the walkthrough
that catches a page that renders but is wrong.

## 1. Fresh clone

```bash
git clone https://github.com/thebenignhacker/atlas.git /tmp/atlas-smoke && cd /tmp/atlas-smoke
npm ci
cp atlas.config.example.json atlas.config.json   # then point scanRoots/todoDirs at real dirs
npm run typecheck && npm run lint && npm test
```

Expected: typecheck and lint print nothing; the test summary reports `# fail 0`.

## 2. Index and dashboard

```bash
npm run setup-db && npm run scan
ATLAS_MODE=local npx next dev -p 3100
```

Expected from `scan`: a repo count that matches what you know is on disk, a todo count,
`parsed N decision cards` (and, if any were refused, `M not ingested (listed on /decisions)`),
and a session-board line. A board that says UNAVAILABLE names the missing parser path. A repo
renamed or transferred on GitHub since it was cloned prints `<old owner>/<old name> is
<owner>/<name> on GitHub now`, and its page links to the new name.

The pages show `public-snapshot.json` as committed, whatever `ATLAS_MODE` holds; `npm run scan`
does not change them until `npm run snapshot` (step 3) writes the file. Open every page and read
the numbers, not just the status code:

| Page | Check |
|---|---|
| `/` | Repo cards present; each card opens its repository page |
| `/repo/<slug>` | The page of one repository; an unknown slug shows "Page not found" |
| `/context` | Cards with freshness badges; a stale card shows its re-verify command |
| `/usage` | Feature counts and a 30-day trend |
| `/activity` | Renders without an error boundary |

Then the CLI, without `npm link`:

```bash
npm run context -- --help
npm run context -- list --stale
npm run context -- add --project smoke --subject "smoke" --claim "smoke card" --source README.md
npm run context -- get --project smoke
npm run context -- retire smoke:smoke   # the id "add" printed as "saved smoke:smoke"
```

Expected: every hint printed by the tool is a command you can paste back.

## 3. Snapshots and the production build

```bash
npm run snapshot          # must exit 0 and write public-snapshot.json
npm run snapshot:owner    # must exit 0; owner-snapshot.json stays git-ignored
git status --short        # only public-snapshot.json may show as modified
ATLAS_MODE=public npm run build && ATLAS_MODE=public npm start
```

Expected on the public build: `grep -c '"decisions"' public-snapshot.json` prints 0, and so does `grep -c '"tokens"' public-snapshot.json`.
On `/` the stat strip holds Repos, Public and Need attention, with no Private, Forks or
Open P0 tile, and the filter bar has no visibility filter and no "Has todos" toggle. At a
375 px width every sidebar icon has its label under it, no filter under the search box sits
alone in half a row, and the sort select shows "Recent activity" in full.

Then check the snapshot's repository links. The command prints each one that does not answer
200 and is expected to print nothing; a `301` line links to an owner or name the repository
has since left:

```bash
node -e 'for (const r of require("./public-snapshot.json").repos) console.log(`https://github.com/${r.owner}/${r.repoName}`)' | sort -u |
  while read -r u; do printf '%s %s\n' "$(curl -s -o /dev/null -I -w '%{http_code}' "$u")" "$u"; done | grep -v '^200 '
```

## 4. Error paths

```bash
npm run context -- frobnicate; echo "exit=$?"            # unknown command: usage, exit 2
npm run context -- add --project x; echo "exit=$?"       # missing args: one-line error, non-zero
ATLAS_DATA_DIR=/tmp/nowhere npm run context -- list; echo "exit=$?"
```

Expected: the last one refuses to create a database and prints the setup-db hint, exit 1,
and `/tmp/nowhere/atlas.db` does not exist afterwards.

## 5. Why each item exists

| Item | The bug it catches |
|---|---|
| typecheck + test on a fresh clone | A failing DB-path test reached main with no CI to stop it (2026-09-03) |
| CLI hints are pasteable | Hints printed `atlas-context …`, a command not on PATH without `npm link` |
| Snapshot holds no `decisions` or `tokens` key | The public snapshot must never carry todos, decisions or session files |
| Public portfolio tiles and filters | The public snapshot carries no private repos, forks or todos, so the Private, Forks and Open P0 tiles read 0 whatever the portfolio held, and the Private option and the "Has todos" toggle matched no repo (test/portfolio/public-view.test.ts) |
| Public filters at 375 px | The sort select takes a row of its own, so with the public view's three filters the freshness filter sat alone in half a row, the other half empty (test/portfolio/public-view.test.ts) |
| Sidebar labels at 375 px | The labels were hidden below md and touch screens do not show a `title` tooltip, so on a phone the icons alone had to tell Context from Usage (test/content/nav-labels.test.ts) |
| Error paths exit non-zero | A silent zero from a refused database open is how a second empty store appears |

## 6. Record

Note the date, commit, and any check that did not match in the pull request or the tag
message. A mismatch is a release blocker until it is explained or fixed.
