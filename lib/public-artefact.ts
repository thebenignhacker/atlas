import fs from "node:fs";
import path from "node:path";
import { publicSnapshotPath } from "@/lib/paths";
import { refreshSignals } from "@/lib/signals";
import type { RepoSummaryRecord } from "@/lib/ai/summary-presentation";
import type { SectionFreshness, SnapshotFreshness } from "@/lib/freshness-shared";
import type { UsageRollup } from "@/lib/usage/types";
import type {
  ActivityEvent,
  AtlasStats,
  ContextCard,
  ContextMetrics,
  RepoWithSignals,
} from "@/lib/types";

/**
 * The one loader the public pages read: the published file,
 * public-snapshot.json, checked for its shape before any page sees it.
 *
 * A page reads this file and nothing else, in every mode: this module imports
 * neither the store nor the module that builds the file, so no import of a
 * page can reach the database. There is no fallback: a file that is absent,
 * not JSON, or of another shape is refused with an Error, and the page shows
 * its empty state.
 *
 * No server-only import, so a test can import it. The check stops at the top
 * level; the rows are the snapshot build's and its gate's.
 */

/** The published file, as the snapshot build writes it. */
export interface PublicArtefact {
  generatedAt: string;
  stats: AtlasStats;
  repos: RepoWithSignals[];
  activity: ActivityEvent[];
  summaries: Record<string, string>;
  /** When each summary was generated (ISO), keyed as `summaries`. Optional. */
  summaryDates?: Record<string, string>;
  contextCards: ContextCard[];
  contextMetrics: ContextMetrics;
  usage: UsageRollup;
  freshness: SnapshotFreshness;
}

type Kind = "string" | "array" | "object";

const REQUIRED: Record<Exclude<keyof PublicArtefact, "summaryDates">, Kind> = {
  generatedAt: "string",
  stats: "object",
  repos: "array",
  activity: "array",
  summaries: "object",
  contextCards: "array",
  contextMetrics: "object",
  usage: "object",
  freshness: "object",
};
const OPTIONAL: Record<"summaryDates", Kind> = { summaryDates: "object" };
const KINDS: Record<string, Kind> = { ...REQUIRED, ...OPTIONAL };

const DEFAULT_NAME = "public-snapshot.json";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function hasKind(v: unknown, kind: Kind): boolean {
  if (kind === "string") return typeof v === "string";
  if (kind === "array") return Array.isArray(v);
  return isPlainObject(v);
}

const ARTICLE: Record<Kind, string> = { string: "a string", array: "an array", object: "an object" };

function check(value: unknown, name: string): PublicArtefact {
  if (!isPlainObject(value)) throw new Error(`${name} does not hold a JSON object.`);
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(KINDS, key)) {
      throw new Error(`${name} has the top-level key "${key}", which the published file does not carry.`);
    }
  }
  for (const key of Object.keys(REQUIRED)) {
    if (!Object.hasOwn(value, key)) throw new Error(`${name} lacks the top-level key "${key}".`);
  }
  for (const [key, kind] of Object.entries(KINDS)) {
    if (Object.hasOwn(value, key) && !hasKind(value[key], kind)) {
      throw new Error(`${name} holds a value for "${key}" that is not ${ARTICLE[kind]}.`);
    }
  }
  return value as unknown as PublicArtefact;
}

/** Check a parsed value against the published file's top-level shape. */
export function checkPublicArtefact(value: unknown): PublicArtefact {
  return check(value, DEFAULT_NAME);
}

/**
 * Read, parse and check the named file, or public-snapshot.json at the
 * repository root. Reads the file on every call.
 */
export function readPublicArtefact(file: string = publicSnapshotPath()): PublicArtefact {
  const name = path.basename(file);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | null)?.code;
    throw new Error(
      code === "ENOENT" ? `${name} was not found.` : `${name} could not be read.`
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${name} is not valid JSON.`);
  }
  return check(value, name);
}

// The checked file, kept for the life of the process once it has been read.
let cached: PublicArtefact | null = null;

function artefact(): PublicArtefact {
  if (!cached) cached = readPublicArtefact();
  return cached;
}

export function getStats(): AtlasStats {
  return artefact().stats;
}

/** The published repositories, their time-based signals measured again at each call. */
export function getRepos(): RepoWithSignals[] {
  return refreshSignals(artefact().repos);
}

export function getRepo(slug: string): RepoWithSignals | null {
  return getRepos().find((r) => r.slug === slug) ?? null;
}

/** A repository's published summary with its date, or null when it has none. */
export function getRepoSummary(slug: string): RepoSummaryRecord | null {
  const snap = artefact();
  const text = snap.summaries[slug];
  if (text === undefined) return null;
  return { text, generatedAt: snap.summaryDates?.[slug] ?? null };
}

export function getActivity(limit = 300): ActivityEvent[] {
  return artefact().activity.slice(0, limit);
}

export function getActivityForRepo(slug: string, limit = 30): ActivityEvent[] {
  return artefact()
    .activity.filter((e) => e.repoSlug === slug)
    .slice(0, limit);
}

export function getContextCards(): ContextCard[] {
  return artefact().contextCards.slice();
}

export function getContextMetrics(): ContextMetrics {
  return artefact().contextMetrics;
}

export function getUsage(): UsageRollup {
  return artefact().usage;
}

/** Freshness for one section, or null (rendered as unavailable) for an unknown section. */
export function getFreshness(section: string): SectionFreshness | null {
  return artefact().freshness[section] ?? null;
}

/** When the published file was built. */
export function getArtifactBuiltAt(): string | null {
  return artefact().generatedAt ?? null;
}
