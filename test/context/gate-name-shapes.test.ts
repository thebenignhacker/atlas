import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { initSchema } from "@/lib/db";

/**
 * Every name on the never-publish list is matched as a whole token whatever its
 * first and last character, the list holds every name a repository goes by
 * (its directory name and its GitHub name), and a name that cannot be matched
 * safely stops the build. The generator's redaction and the gate's checks read
 * names by one shared rule (namePattern in lib/snapshot).
 *
 * A word boundary (`\b`) before a `.` that follows a space, or after a `-` that
 * precedes one, never holds, so a name such as `.ops-notes` or `ops-notes-`
 * read as `\bname\b` was never found where it stands alone. Each test runs the
 * real publish gate on a seeded throwaway tree in a child process and asserts
 * on its exit status, its output and the artifact it writes.
 */

const repoRoot = process.cwd();
const dirs: string[] = [];

after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

interface Row {
  slug: string;
  name: string;
  repoName: string | null;
  /** Defaults to testorg. */
  owner?: string | null;
  /** Defaults to public; "unknown" when GitHub did not answer for the row. */
  visibility?: string;
  lastCommitAt?: string;
}

/** A commit event of a row, with the given title. */
interface Commit {
  repoSlug: string;
  sha: string;
  title: string;
}

/** A public, active context card on a published row. */
interface Card {
  id: string;
  repoSlug: string;
  project: string;
}

// Every case also holds this unrelated repository, which stays published and
// carries the commits and cards below.
const PLAIN: Row = { slug: "testorg-plain", name: "plain", repoName: "plain" };

function runGate(opts: {
  sensitiveRepos: string[];
  publicOwners: string[];
  rows: Row[];
  commits?: Commit[];
  cards?: Card[];
  /** The child's HOME; the parent's when absent. */
  home?: string;
}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-gate-shapes-"));
  const dataDir = path.join(work, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  dirs.push(work);

  fs.writeFileSync(
    path.join(work, "atlas.config.json"),
    JSON.stringify({
      scanRoots: [],
      todoDirs: [],
      github: { user: "tester", orgs: [] },
      publicOwners: opts.publicOwners,
      sensitiveRepos: opts.sensitiveRepos,
    })
  );

  const db = new Database(path.join(dataDir, "atlas.db"));
  initSchema(db);
  const repo = db.prepare(
    "INSERT INTO repos (slug, name, path, owner, repoName, visibility, isFork, lastCommitAt) VALUES (?,?,?,?,?,?,?,?)"
  );
  const event = db.prepare(
    "INSERT INTO activity (id, repoSlug, type, title, ts, meta) VALUES (?,?,?,?,?,?)"
  );
  const at = "2026-01-10T00:00:00.000Z";
  for (const r of opts.rows) {
    const owner = r.owner === undefined ? "testorg" : r.owner;
    repo.run(r.slug, r.name, `/x/${r.slug}`, owner, r.repoName, r.visibility ?? "public", 0, r.lastCommitAt ?? at);
  }
  for (const c of opts.commits ?? []) {
    const id = createHash("md5").update(`${c.repoSlug}:${c.sha}`).digest("hex");
    event.run(id, c.repoSlug, "commit", c.title, at, JSON.stringify({ sha: c.sha }));
  }
  const card = db.prepare(
    `INSERT INTO context_cards (id, project, repoSlug, subject, claim, derivedAt, lastVerifiedAt,
       freshness, status, visibility, sensitive, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  for (const c of opts.cards ?? [])
    card.run(c.id, c.project, c.repoSlug, "a runbook", "kept up to date", at, at, "fresh", "active", "public", 0, at, at);
  db.close();

  const env: NodeJS.ProcessEnv = { ...process.env, ATLAS_ROOT: work, ATLAS_DATA_DIR: dataDir };
  if (opts.home !== undefined) {
    fs.mkdirSync(opts.home, { recursive: true });
    env.HOME = opts.home;
  }
  const r = spawnSync("npx", ["tsx", "scripts/snapshot.ts"], { cwd: repoRoot, encoding: "utf8", env });
  const file = path.join(work, "public-snapshot.json");
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const snapshot = text
    ? (JSON.parse(text) as {
        repos: { slug: string; name: string }[];
        activity: { title: string }[];
        contextCards: { id: string; project: string }[];
      })
    : null;
  return { status: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, snapshot, text, work };
}

const commit = (title: string, sha = "a1b2c3d4e5f60718"): Commit => ({ repoSlug: PLAIN.slug, sha, title });
const card = (project: string): Card => ({ id: "card-one", repoSlug: PLAIN.slug, project });

function assertStops(r: ReturnType<typeof runGate>, what: string) {
  assert.notEqual(r.status, 0, `the gate must refuse ${what}; got:\n${r.out}`);
  assert.equal(r.snapshot, null, `no artifact may be written for ${what}`);
}

test("(a) a listed name that begins with a dot is found where it stands", () => {
  const listed: Row = { slug: "testorg-ops-notes", name: ".ops-notes", repoName: ".ops-notes" };
  const base = { sensitiveRepos: [listed.slug], publicOwners: ["testorg"], rows: [listed, PLAIN] };

  const clean = runGate(base);
  assert.equal(clean.status, 0, `clean input must publish; got:\n${clean.out}`);

  const r = runGate({ ...base, cards: [card("notes in .ops-notes")] });
  assertStops(r, "a card project that names .ops-notes");
  assert.match(r.out, /sensitive repo identifier "\.ops-notes"/);
});

test("(b) a listed name that ends with a dash is redacted in a commit title and refused in a card project", () => {
  const listed: Row = { slug: "testorg-ops-notes", name: "ops-notes-", repoName: "ops-notes-" };
  const base = { sensitiveRepos: [listed.slug], publicOwners: ["testorg"], rows: [listed, PLAIN] };

  const w = runGate({ ...base, commits: [commit("sync from ops-notes- today")] });
  assert.equal(w.status, 0, `the gate must write the snapshot; got:\n${w.out}`);
  assert.ok(w.snapshot && w.text);
  assert.deepEqual(w.snapshot.activity.map((e) => e.title), ["sync from [private] today"]);
  assert.ok(!w.text.includes("ops-notes"), "the listed name must not be in the artifact");

  const r = runGate({ ...base, cards: [card("the ops-notes- runbook")] });
  assertStops(r, "a card project that names ops-notes-");
  assert.match(r.out, /sensitive repo identifier "ops-notes-"/);
});

test("(c) a repository's GitHub name is withheld beside its directory name", () => {
  // A private repository in a directory named otherwise than on GitHub, and a
  // listed, GitHub-public one likewise.
  const hidden: Row = { slug: "testorg-pb-work", name: "pb-work", repoName: "planning-board", visibility: "private" };
  const listed: Row = { slug: "testorg-lc", name: "lc", repoName: "ledger-core" };
  const base = { sensitiveRepos: [listed.slug], publicOwners: ["testorg", "otherorg"], rows: [hidden, listed, PLAIN] };

  const w = runGate({ ...base, commits: [commit("merge planning-board-notes and ledger-core")] });
  assert.equal(w.status, 0, `the gate must write the snapshot; got:\n${w.out}`);
  assert.ok(w.snapshot && w.text);
  assert.deepEqual(w.snapshot.activity.map((e) => e.title), ["merge [private] and [private]"]);
  assert.ok(!w.text.includes("planning-board"), "the private GitHub name must not be in the artifact");
  assert.ok(!w.text.includes("ledger-core"), "the listed GitHub name must not be in the artifact");

  const p = runGate({ ...base, cards: [card("planning-board-notes")] });
  assertStops(p, "a card project that names a private repository's GitHub name");
  assert.match(p.out, /hidden repo name "planning-board"/);

  const l = runGate({ ...base, cards: [card("ledger-core")] });
  assertStops(l, "a card project that names a listed repository's GitHub name");
  assert.match(l.out, /sensitive repo identifier "ledger-core"/);

  // Another owner's repository of that name is published: the name is in the
  // artifact as its own, and the build keeps it as written.
  const other: Row = { slug: "otherorg-ledger-core", name: "ledger-core", repoName: "ledger-core", owner: "otherorg" };
  const k = runGate({
    ...base,
    rows: [...base.rows, other],
    commits: [commit("bump ledger-core")],
    cards: [card("ledger-core")],
  });
  assert.equal(k.status, 0, `the gate must write the snapshot; got:\n${k.out}`);
  assert.ok(k.snapshot);
  assert.deepEqual(k.snapshot.repos.map((x) => x.slug).sort(), ["otherorg-ledger-core", "testorg-plain"]);
  assert.deepEqual(k.snapshot.activity.map((e) => e.title), ["bump ledger-core"]);
  assert.deepEqual(k.snapshot.contextCards.map((c) => c.project), ["ledger-core"]);
});

test("(d) a name that holds no letter or digit stops the build and names its row", () => {
  const listed: Row = { slug: "testorg-dashes", name: "--", repoName: null, owner: null, visibility: "unknown" };
  const a = runGate({ sensitiveRepos: [listed.slug], publicOwners: ["testorg"], rows: [listed, PLAIN] });
  assertStops(a, "a listed directory name with no letter or digit");
  assert.match(a.out, /testorg-dashes/);
  assert.match(a.out, /cannot be matched/);

  const hidden: Row = { slug: "testorg-rule-line", name: "rule-line", repoName: "-----", visibility: "private" };
  const b = runGate({ sensitiveRepos: [], publicOwners: ["testorg"], rows: [hidden, PLAIN] });
  assertStops(b, "a private GitHub name with no letter or digit");
  assert.match(b.out, /testorg-rule-line/);
  assert.match(b.out, /cannot be matched/);

  // An absent repoName is not a name: the same rows with it null publish.
  const c = runGate({
    sensitiveRepos: [],
    publicOwners: ["testorg"],
    rows: [{ ...hidden, repoName: null }, PLAIN],
  });
  assert.equal(c.status, 0, `an absent repoName must not stop the build; got:\n${c.out}`);
});

test("(e) a clone directory is read by the shared rule", () => {
  // A listed row GitHub did not answer for, and a published repository with an
  // unpublished second clone whose directory begins with the listed name. The
  // clone's slug lacks the listed slug, and nothing in the text names either.
  const listed: Row = { slug: "testorg-ops-notes", name: ".ops-notes", repoName: null, owner: null, visibility: "unknown" };
  const hub: Row = { slug: "testorg-notes-hub", name: "notes-hub", repoName: "notes-hub", lastCommitAt: "2026-01-09T00:00:00.000Z" };
  const clone: Row = { slug: "scratch-wt", name: ".ops-notes-wt", repoName: "notes-hub", lastCommitAt: "2026-01-08T00:00:00.000Z" };
  const base = { sensitiveRepos: [listed.slug], publicOwners: ["testorg"] };

  const clean = runGate({ ...base, rows: [listed, hub, PLAIN] });
  assert.equal(clean.status, 0, `clean input must publish; got:\n${clean.out}`);

  const r = runGate({ ...base, rows: [listed, hub, clone, PLAIN] });
  assertStops(r, "an unpublished clone in a directory that names the listed repository");
  assert.match(r.out, /sensitive repo identifier "\.ops-notes" names "scratch-wt"/);
});

test("(f) a user name that ends with a dash is found where it stands", () => {
  const home = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "atlas-gate-home-")), "demo-user-");
  dirs.push(path.dirname(home));
  const base = { sensitiveRepos: [], publicOwners: ["testorg"], rows: [PLAIN], home };

  const clean = runGate({ ...base, cards: [card("tooling")] });
  assert.equal(clean.status, 0, `clean input must publish; got:\n${clean.out}`);

  const r = runGate({ ...base, cards: [card("notes of demo-user- here")] });
  assertStops(r, "a card project that holds the user name");
  assert.match(r.out, /system username "demo-user-" present/);
});
