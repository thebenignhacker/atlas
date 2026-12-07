import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { initSchema } from "@/lib/db";

/**
 * The public activity list is a projection: each field of each published event
 * is built from a value the list itself shows, and the filter for what is
 * published runs before the limit of 4000 rows.
 *
 * Every slug, name, title and sha below is made up. The databases are temp
 * files; the Node test runner runs each test file in its own process, so
 * ATLAS_DATA_DIR and the chdir to a temp config dir stay inside this file.
 */

const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-projection-work-"));
const mainDir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-projection-main-"));
const feedDir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-projection-feed-"));
const ownDir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-projection-own-"));
const cloneDir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-projection-clone-"));
const origCwd = process.cwd();

const CARD = "exampleorg-widget";
const CLONE = "marker-clone-slug";

// The id the scan gives a commit event of the card's own clone.
const eventId = (slug: string, sha: string): string =>
  createHash("md5").update(`${slug}:${sha}`).digest("hex");

// Values that are in the store's rows and never in what the list shows: each
// row's id, its scan time and its meta's directory, and the second clone's slug.
const MARKERS = [
  CLONE,
  "marker-id-1", "marker-id-2", "marker-id-3", "marker-id-4", "marker-id-5", "marker-id-6",
  "marker-scan-1", "marker-scan-2", "marker-scan-3", "marker-scan-4", "marker-scan-5", "marker-scan-6",
  "marker-meta-1", "marker-meta-2", "marker-meta-3", "marker-meta-4", "marker-meta-5", "marker-meta-6",
];

interface Row {
  id: string;
  repoSlug: string;
  title: string;
  ts: string;
  meta: string | null;
  scannedAt: string;
}

const meta = (sha: string | null, repo: string): string =>
  JSON.stringify(sha === null ? { repo } : { sha, repo });

// The card's own clone and a second clone of the same GitHub repository, both
// published, and a private repository of the same owner.
function seed(dir: string, events: Row[], hiddenEvents = 0): void {
  const db = new Database(path.join(dir, "atlas.db"));
  initSchema(db);
  const repo = db.prepare(
    "INSERT INTO repos (slug, name, path, owner, repoName, visibility, isFork, lastCommitAt) VALUES (?,?,?,?,?,?,?,?)"
  );
  repo.run(CARD, "widget", "/x/widget", "exampleorg", "widget", "public", 0, "2026-03-02T00:00:00.000Z");
  repo.run(CLONE, "widget-wt", "/x/widget-wt", "exampleorg", "widget", "public", 0, "2026-03-01T00:00:00.000Z");
  repo.run("exampleorg-quarry", "quarry", "/x/quarry", "exampleorg", "quarry", "private", 0, "2026-11-01T00:00:00.000Z");
  const event = db.prepare(
    "INSERT INTO activity (id, repoSlug, type, title, ts, meta, scannedAt) VALUES (?,?,?,?,?,?,?)"
  );
  const insert = db.transaction(() => {
    for (const e of events) event.run(e.id, e.repoSlug, "commit", e.title, e.ts, e.meta, e.scannedAt);
    // Rows of a clone that is not published, all newer than the published ones.
    for (let i = 0; i < hiddenEvents; i++) {
      const ts = new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString();
      event.run(`hidden-${i}`, "exampleorg-quarry", "commit", `hidden change ${i}`, ts, meta(`9${String(i).padStart(7, "0")}`, "quarry"), ts);
    }
  });
  insert();
  db.close();
}

const MAIN: Row[] = [
  // The card's own clone.
  { id: "marker-id-1", repoSlug: CARD, title: "add the widget frame", ts: "2026-03-01T10:00:00.000Z", meta: meta("a1b2c3d4", "marker-meta-1"), scannedAt: "marker-scan-1" },
  // The second clone, with a commit only it holds.
  { id: "marker-id-2", repoSlug: CLONE, title: "tune the widget gears", ts: "2026-03-02T10:00:00.000Z", meta: meta("e5f6a7b8", "marker-meta-2"), scannedAt: "marker-scan-2" },
  // A commit both clones hold.
  { id: "marker-id-3", repoSlug: CARD, title: "shared root", ts: "2026-02-01T10:00:00.000Z", meta: meta("0f0f0f0f", "marker-meta-3"), scannedAt: "marker-scan-3" },
  { id: "marker-id-4", repoSlug: CLONE, title: "shared root", ts: "2026-02-01T10:00:00.000Z", meta: meta("0f0f0f0f", "marker-meta-4"), scannedAt: "marker-scan-4" },
  // An event whose meta records no sha.
  { id: "marker-id-5", repoSlug: CARD, title: "a commit with no sha", ts: "2026-01-15T10:00:00.000Z", meta: meta(null, "marker-meta-5"), scannedAt: "marker-scan-5" },
];

// The event with no sha, once in the card's own clone and once in the second
// clone, each with other values in the fields the list does not show.
const NO_SHA = { title: "a commit with no sha", ts: "2026-01-15T10:00:00.000Z" };
const OWN_NO_SHA: Row[] = [{ ...NO_SHA, id: "marker-id-5", repoSlug: CARD, meta: meta(null, "marker-meta-5"), scannedAt: "marker-scan-5" }];
const CLONE_NO_SHA: Row[] = [{ ...NO_SHA, id: "marker-id-6", repoSlug: CLONE, meta: meta(null, "marker-meta-6"), scannedAt: "marker-scan-6" }];

async function snapshotOf(dir: string) {
  process.env.ATLAS_DATA_DIR = dir;
  const { generatePublicSnapshot } = await import("@/lib/snapshot");
  return generatePublicSnapshot();
}

before(() => {
  fs.writeFileSync(
    path.join(work, "atlas.config.json"),
    JSON.stringify({
      scanRoots: [],
      scanDepth: 2,
      todoDirs: [],
      github: { user: "tester", orgs: [] },
      exclude: [],
      publicOwners: ["exampleorg"],
      sensitiveRepos: [],
    })
  );
  process.chdir(work);
  seed(mainDir, MAIN, 4001);
  seed(feedDir, MAIN);
  seed(ownDir, OWN_NO_SHA);
  seed(cloneDir, CLONE_NO_SHA);
});

after(() => {
  process.chdir(origCwd);
  for (const d of [work, mainDir, feedDir, ownDir, cloneDir]) fs.rmSync(d, { recursive: true, force: true });
});

test("rows of clones that are not published do not push a published repository's events out of the list", async () => {
  const snap = await snapshotOf(mainDir);
  assert.deepEqual(
    snap.activity.map((e) => e.title).sort(),
    ["a commit with no sha", "add the widget frame", "shared root", "tune the widget gears"]
  );
  assert.ok(snap.activity.every((e) => e.repoSlug === CARD));
});

test("an event read from a second clone has the id of the card's slug and the sha, as the card's own clone gives", async () => {
  const snap = await snapshotOf(feedDir);
  const idOf = (title: string): string[] =>
    snap.activity.filter((e) => e.title === title).map((e) => e.id);
  assert.deepEqual(idOf("tune the widget gears"), [eventId(CARD, "e5f6a7b8")]);
  assert.deepEqual(idOf("add the widget frame"), [eventId(CARD, "a1b2c3d4")]);
  // A commit both clones hold is published once, with the same id.
  assert.deepEqual(idOf("shared root"), [eventId(CARD, "0f0f0f0f")]);
});

test("no field of a published event is a value the store holds and the list does not show", async () => {
  const snap = await snapshotOf(feedDir);
  for (const e of snap.activity) {
    for (const [field, value] of Object.entries(e)) {
      for (const m of MARKERS) {
        assert.ok(
          typeof value !== "string" || !value.includes(m),
          `${field} of "${e.title}" holds ${m}: ${value}`
        );
      }
    }
    // One scan time for the whole list: the build time.
    assert.equal(e.scannedAt, snap.generatedAt);
  }
  const metaOf = (title: string): unknown =>
    JSON.parse(snap.activity.find((e) => e.title === title)?.meta ?? "null");
  assert.deepEqual(metaOf("add the widget frame"), { sha: "a1b2c3d4", repo: "widget" });
  assert.deepEqual(metaOf("tune the widget gears"), { sha: "e5f6a7b8", repo: "widget" });
  assert.equal(metaOf("a commit with no sha"), null);
});

test("an event with no sha takes its id from the card's slug, type, title and time alone", async () => {
  const own = (await snapshotOf(ownDir)).activity;
  const clone = (await snapshotOf(cloneDir)).activity;
  assert.equal(own.length, 1);
  assert.equal(clone.length, 1);
  // The same published values give the same id, whatever the store row held.
  assert.equal(own[0].id, clone[0].id);
  for (const e of [own[0], clone[0]]) {
    assert.equal(e.repoSlug, CARD);
    assert.equal(e.meta, null);
    assert.ok(!MARKERS.some((m) => e.id.includes(m)), `the id is a store value: ${e.id}`);
  }
});
