import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { DECISION, FIXTURE_CONFIG, FIXTURE_HOME, PLANTED, PRIVATE, TODO, fillStore } from "./fixture";
import type { PlantedValue } from "@/lib/publish/planted-row";

/**
 * The public snapshot build proves its guard in the same run: before it reads
 * the real store, it builds a clean synthetic store and must write it, and a
 * store with four planted private values (a private repository's name, a
 * local path, a decision record's file path and a todo's title) and must
 * refuse each, or it stops. Cells (a) to (d) run the real build in a child
 * process on a throwaway tree seeded by the fixture; cell (e) runs the check
 * in process on stub builds.
 */

const repoRoot = process.cwd();
const dirs: string[] = [];

after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

/** The line each kind of planted value is refused by. */
const LINE: Record<PlantedValue["kind"], RegExp> = {
  "repository-name": new RegExp(`hidden repo name "${PRIVATE.name}" referenced in snapshot text`, "g"),
  "local-path": /absolute filesystem path present/g,
  title: new RegExp(`private title "${TODO.title}" present \\(todos ${TODO.id}\\)`, "g"),
  "record-path": new RegExp(
    `record file path "${DECISION.path.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}" present \\(decisions ${DECISION.id}\\)`,
    "g"
  ),
};

const CHECK_LINES = /^atlas: planted-row check: .*$/gm;

/** Run `npm run snapshot`'s file on a seeded tree; `planted` null leaves the tree without a store. */
function runBuild(planted: PlantedValue[] | null) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-planted-row-test-"));
  dirs.push(work);
  const dataDir = path.join(work, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const home = path.join(work, path.basename(FIXTURE_HOME));
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(work, "atlas.config.json"), JSON.stringify(FIXTURE_CONFIG));
  if (planted !== null) {
    const db = new Database(path.join(dataDir, "atlas.db"));
    fillStore(db, planted);
    db.close();
  }
  const r = spawnSync("npx", ["tsx", "scripts/snapshot.ts"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, ATLAS_ROOT: work, ATLAS_DATA_DIR: dataDir, HOME: home },
  });
  const file = path.join(work, "public-snapshot.json");
  return {
    status: r.status ?? -1,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
    written: fs.existsSync(file),
  };
}

const count = (out: string, re: RegExp): number => (out.match(re) ?? []).length;

function assertCheckPassed(out: string) {
  assert.match(out, /^atlas: planted-row check: control rows in \d+, rows out [1-9]\d*, files 1$/m, out);
  assert.match(out, /^atlas: planted-row check: planted 4, refused 4, files 0$/m, out);
}

test("(a) a control store is written, after both check lines", () => {
  const r = runBuild([]);
  for (const line of r.out.match(CHECK_LINES) ?? []) console.log(line);
  assert.equal(r.status, 0, `the control store must publish; got:\n${r.out}`);
  assert.ok(r.written, "the artifact must be written");
  assertCheckPassed(r.out);
  assert.doesNotMatch(r.out, /planted-row check failed/);
});

test("(b) a planted store is refused, by one line of each kind", () => {
  const r = runBuild(PLANTED);
  assert.notEqual(r.status, 0, `the planted store must be refused; got:\n${r.out}`);
  assert.equal(r.written, false, "no artifact may be written");
  assertCheckPassed(r.out);
  for (const [kind, re] of Object.entries(LINE))
    assert.equal(count(r.out, re), 1, `one ${kind} line expected; got:\n${r.out}`);
});

test("(c) each planted value is refused by the line of its own kind and by no other", () => {
  for (const value of PLANTED) {
    const r = runBuild([value]);
    assert.notEqual(r.status, 0, `the ${value.kind} value must be refused; got:\n${r.out}`);
    assert.equal(r.written, false, `no artifact may be written for the ${value.kind} value`);
    assertCheckPassed(r.out);
    for (const [kind, re] of Object.entries(LINE))
      assert.equal(
        count(r.out, re),
        kind === value.kind ? 1 : 0,
        `the ${value.kind} value: ${kind} lines; got:\n${r.out}`
      );
  }
});

test("(d) with no store, the check runs, then the build exits 1 and writes nothing", () => {
  const r = runBuild(null);
  assert.equal(r.status, 1, r.out);
  assert.equal(r.written, false);
  assertCheckPassed(r.out);
  const lines = r.out.split("\n");
  const lastCheck = lines.findLastIndex((l) => l.startsWith("atlas: planted-row check:"));
  const missing = lines.findIndex((l) => l.includes("atlas: database not found."));
  assert.ok(lastCheck !== -1 && missing > lastCheck, `the check must run before the store is opened; got:\n${r.out}`);
});

test("(e) the check fails a build that refuses too little, or refuses the control, and removes its folders", async () => {
  const { runPlantedRowCheck } = await import("@/lib/publish/planted-row");
  type Check = typeof runPlantedRowCheck;
  type BuildTo = Parameters<Check>[0];
  const { controlInput, plantedInput } = await import("./fixture");
  const control = controlInput();
  const planted = plantedInput();
  const seen: string[] = [];
  const published = { repos: [{}], activity: [{}], contextCards: [{}] };
  const stub =
    (decide: (isPlanted: boolean) => PlantedValue["kind"][]): BuildTo =>
    (source, file) => {
      seen.push(path.dirname(file));
      const kinds = decide(source.db === planted.db);
      if (kinds.length === 0) fs.writeFileSync(file, "{}");
      return { refusals: kinds.map((kind) => ({ kind, line: `refused ${kind}` })), snapshot: published };
    };
  try {
    const nothing = runPlantedRowCheck(stub(() => []), control, planted);
    assert.equal(nothing.ok, false, nothing.lines.join("\n"));
    assert.match(nothing.lines[1], /planted 4, refused 0, files 1$/);

    const three = runPlantedRowCheck(
      stub((p) => (p ? ["repository-name", "local-path", "title"] : [])),
      control,
      planted
    );
    assert.equal(three.ok, false, three.lines.join("\n"));
    assert.match(three.lines[0], /files 1$/);
    assert.match(three.lines[1], /planted 4, refused 3, files 0$/);

    const all = runPlantedRowCheck(
      stub(() => ["repository-name", "local-path", "title", "record-path"]),
      control,
      planted
    );
    assert.equal(all.ok, false, all.lines.join("\n"));
    assert.match(all.lines[0], /files 0$/);
    assert.match(all.lines[1], /planted 4, refused 4, files 0$/);
  } finally {
    control.db.close();
    planted.db.close();
  }
  assert.equal(seen.length, 6);
  for (const d of seen) assert.equal(fs.existsSync(d), false, `${d} must be removed`);
});
