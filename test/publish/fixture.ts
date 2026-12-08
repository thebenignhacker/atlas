// Every name, title and path in this file is invented and belongs to nobody:
// no person, account, organisation, repository or machine.
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { initSchema } from "@/lib/db";
import { mergeConfig, type AtlasConfig } from "@/lib/config";
import type { PlantedValue, SyntheticInput } from "@/lib/publish/planted-row";

/**
 * The one builder of synthetic values for the planted-row check, used by the
 * public snapshot build (scripts/snapshot.ts) before it reads the real store,
 * and by the tests of that check.
 *
 * The control holds a published repository with a commit and a public card, a
 * private repository whose name the gate counts as distinctive, and a todos
 * and a decisions row, each with a title of 12 characters or more and a path
 * outside the home roots the gate's path check reads. The planted input adds
 * four public cards, each with one private value as its project, which the
 * build keeps as written.
 */

const AT = "2026-01-10T00:00:00.000Z";

/** The user config the synthetic inputs are built with (as atlas.config.json would hold it). */
export const FIXTURE_CONFIG: Partial<AtlasConfig> = {
  scanRoots: [],
  todoDirs: [],
  github: { user: "fixture-user", orgs: [] },
  publicOwners: ["fixture-org"],
  sensitiveRepos: [],
};

/** A made-up home directory; its last part is no word of the control. */
export const FIXTURE_HOME = "/nonexistent/wrenhollow";

export const PUBLISHED = { slug: "fixture-org-lanternworks", name: "lanternworks" };
export const PRIVATE = { slug: "fixture-org-saltmarsh-ledger", name: "saltmarsh-ledger" };
export const TODO = {
  id: "todo-fixture-1",
  title: "Rotate the harbour lantern rota",
  path: "/srv/fixture-records/todos/harbour-rota.md",
};
export const DECISION = {
  id: "decision-fixture-1",
  title: "Keep the quiet tide schedule",
  path: "/srv/fixture-records/decisions/2026-01-04-tide.md",
};

/** The four private values the planted input carries, one of each kind. */
export const PLANTED: PlantedValue[] = [
  { kind: "repository-name", value: PRIVATE.name },
  { kind: "local-path", value: "/home/brackenfold/notes/plan.md" },
  { kind: "record-path", value: DECISION.path },
  { kind: "title", value: TODO.title },
];

/**
 * Fill the store connection `db` with the control rows and one public card per
 * planted value. Creates the schema first.
 */
export function fillStore(db: Database.Database, planted: PlantedValue[] = []): void {
  initSchema(db);
  const repo = db.prepare(
    "INSERT INTO repos (slug, name, path, owner, repoName, visibility, isFork, lastCommitAt) VALUES (?,?,?,?,?,?,?,?)"
  );
  repo.run(PUBLISHED.slug, PUBLISHED.name, `/x/${PUBLISHED.name}`, "fixture-org", PUBLISHED.name, "public", 0, AT);
  repo.run(PRIVATE.slug, PRIVATE.name, `/x/${PRIVATE.name}`, "fixture-org", PRIVATE.name, "private", 0, AT);

  const sha = "a1b2c3d4e5f60718";
  db.prepare("INSERT INTO activity (id, repoSlug, type, title, ts, meta) VALUES (?,?,?,?,?,?)").run(
    createHash("md5").update(`${PUBLISHED.slug}:${sha}`).digest("hex"),
    PUBLISHED.slug,
    "commit",
    "Tidy the build notes",
    AT,
    JSON.stringify({ sha })
  );

  const card = db.prepare(
    `INSERT INTO context_cards (id, project, repoSlug, subject, claim, derivedAt, lastVerifiedAt,
       freshness, status, visibility, sensitive, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  const publicCard = (id: string, project: string) =>
    card.run(id, project, PUBLISHED.slug, "a runbook", "kept up to date", AT, AT, "fresh", "active", "public", 0, AT, AT);
  publicCard("card-lanternworks", PUBLISHED.name);
  for (const p of planted) publicCard(`card-planted-${p.kind}`, p.value);

  db.prepare("INSERT INTO todos (id, path, title) VALUES (?,?,?)").run(TODO.id, TODO.path, TODO.title);
  db.prepare("INSERT INTO decisions (id, path, title) VALUES (?,?,?)").run(DECISION.id, DECISION.path, DECISION.title);
}

/** Rows of repos, activity and context_cards in `db`. */
export function countRows(db: Database.Database): number {
  return ["repos", "activity", "context_cards"].reduce(
    (n, table) => n + (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n,
    0
  );
}

/** A synthetic input on an in-memory store holding the control and the given planted values. */
export function syntheticInput(planted: PlantedValue[] = []): SyntheticInput {
  const db = new Database(":memory:");
  fillStore(db, planted);
  return {
    db,
    config: mergeConfig(FIXTURE_CONFIG),
    home: FIXTURE_HOME,
    rowsIn: countRows(db),
    planted,
  };
}

/** The clean input: the control alone. */
export const controlInput = (): SyntheticInput => syntheticInput([]);

/** The control with the four planted values. */
export const plantedInput = (): SyntheticInput => syntheticInput(PLANTED);
