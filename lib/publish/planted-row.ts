import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import type { AtlasConfig } from "@/lib/config";

/**
 * A build that guards what is published proves its guard in the same run.
 * Before it reads real input, its own build and refusal code must write a
 * clean synthetic input and refuse one with planted private values, naming
 * each, or the build stops.
 *
 * This module holds the check only. It is handed the build (`buildTo`) and the
 * two synthetic inputs, and reads no environment value, no store and no
 * config of its own.
 */

/** What a refusal is about. Every planted value has one of the first four. */
export type RefusalKind = "repository-name" | "local-path" | "title" | "record-path" | "other";

export interface Refusal {
  kind: RefusalKind;
  line: string;
}

/** What a build reads: a store, a config and a home directory. */
export interface BuildSource {
  db: Database.Database;
  config: AtlasConfig;
  home: string;
}

/** A private value written into a synthetic input, and the kind of refusal it must draw. */
export interface PlantedValue {
  kind: Exclude<RefusalKind, "other">;
  value: string;
}

/** A synthetic input: a source, its row count, and the values planted in it. */
export interface SyntheticInput extends BuildSource {
  /** Rows of repos, activity and context_cards in the input's store. */
  rowsIn: number;
  planted: PlantedValue[];
}

/** The rows a built artifact publishes, as counted here. */
export interface PublishedRows {
  repos: unknown[];
  activity: unknown[];
  contextCards: unknown[];
}

export interface BuildResult<S extends PublishedRows = PublishedRows> {
  refusals: Refusal[];
  snapshot: S | null;
}

/** Builds `source`, gates it, and writes `file` only when nothing is refused. */
export type BuildTo<S extends PublishedRows = PublishedRows> = (
  source: BuildSource,
  file: string
) => BuildResult<S>;

export interface PlantedRowCheck {
  ok: boolean;
  lines: string[];
  /** The refusals of the control input; any one fails the check. */
  control: Refusal[];
  /** The refusals of the planted input. */
  planted: Refusal[];
}

/** The number of planted values a planted input must hold. */
export const PLANTED_COUNT = 4;

interface Run {
  refusals: Refusal[];
  rowsOut: number;
  files: number;
}

/** Calls buildTo on a fresh temporary folder, counts its files, and removes it, on failure too. */
function runOnce<S extends PublishedRows>(buildTo: BuildTo<S>, input: SyntheticInput): Run {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-planted-row-"));
  try {
    let result: BuildResult<S>;
    try {
      result = buildTo(
        { db: input.db, config: input.config, home: input.home },
        path.join(dir, "public-snapshot.json")
      );
    } catch (e) {
      result = {
        refusals: [{ kind: "other", line: `the build threw: ${e instanceof Error ? e.message : String(e)}` }],
        snapshot: null,
      };
    }
    const s = result.snapshot;
    return {
      refusals: result.refusals,
      rowsOut: s ? s.repos.length + s.activity.length + s.contextCards.length : 0,
      files: fs.readdirSync(dir).length,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Run the build on the control input, then on the planted one. The check
 * passes only when the control is refused nothing, publishes one row or more
 * and writes one file, and the planted input holds four planted values, each
 * of whose kinds is among its refusals, and writes no file.
 */
export function runPlantedRowCheck<S extends PublishedRows>(
  buildTo: BuildTo<S>,
  control: SyntheticInput,
  planted: SyntheticInput
): PlantedRowCheck {
  const c = runOnce(buildTo, control);
  const p = runOnce(buildTo, planted);
  const kinds = new Set(p.refusals.map((r) => r.kind));
  const refused = planted.planted.filter((v) => kinds.has(v.kind)).length;
  const lines = [
    `atlas: planted-row check: control rows in ${control.rowsIn}, rows out ${c.rowsOut}, files ${c.files}`,
    `atlas: planted-row check: planted ${planted.planted.length}, refused ${refused}, files ${p.files}`,
  ];
  const ok =
    c.refusals.length === 0 &&
    c.rowsOut >= 1 &&
    c.files === 1 &&
    planted.planted.length === PLANTED_COUNT &&
    refused === PLANTED_COUNT &&
    p.files === 0;
  return { ok, lines, control: c.refusals, planted: p.refusals };
}
