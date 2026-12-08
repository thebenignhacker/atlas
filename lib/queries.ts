import "server-only";
import { getReadDb, getMeta } from "@/lib/db";
import { computeSignals, refreshSignals } from "@/lib/signals";
import { loadPublicSnapshot } from "@/lib/snapshot";
import { getLatestOutput } from "@/lib/ai/cache";
import type { RepoSummaryRecord } from "@/lib/ai/summary-presentation";
import { isPublicMode } from "@/lib/mode";
import type { ResolvedMode } from "@/lib/mode";
import { getCards, getSessions as getSessionsFromDb } from "@/lib/context/store";
import { getMetrics } from "@/lib/context/metrics";
import { computeFreshness } from "@/lib/freshness";
import type { SectionFreshness } from "@/lib/freshness-shared";
import { getToolEvents, getUsageCarry, getUsageRequests } from "@/lib/usage/store";
import { EMPTY_TOKENS, rollupTokens, type TokenRollup } from "@/lib/usage/token-rollup";
import { HEADROOM_NOTE } from "@/lib/usage/headroom";
import { rollupEvents } from "@/lib/usage/rollup";
import type { SessionBoard } from "@/lib/session-board-shared";
import { EMPTY_USAGE, type UsageRollup } from "@/lib/usage/types";
import { DEFAULT_PUBLIC_USAGE_PROJECTS } from "@/lib/usage/catalog-meta";
import { loadConfig } from "@/lib/config";
import { ACTIVITY_NEWEST_FIRST, newestFirst } from "@/lib/util/date";
import type {
  ActivityEvent,
  ContextCard,
  ContextMetrics,
  Decision,
  DecisionSkip,
  Repo,
  RepoSignals,
  Session,
  Todo,
} from "@/lib/types";

export interface RepoWithSignals extends Repo {
  signals: RepoSignals;
  openTodos: number;
}

// Re-exported for the few non-page importers that still check the env mode.
export { isPublicMode };

export interface AtlasStats {
  lastScanAt: string | null;
  repoCount: number;
  todoCount: number;
  activityCount: number;
  publicCount: number;
  privateCount: number;
  forkCount: number;
  needsAttention: number;
  openP0: number;
}

/**
 * Every query takes an explicit mode (from atlasMode()) as its FIRST argument.
 * There are two: "public" reads the sanitized published snapshot; "local" reads
 * the SQLite DB on the machine the site runs on. Threading the mode as a
 * required argument means a page cannot read the local store without naming
 * the local mode, and every value but "local" resolves to "public".
 */

export function getStats(mode: ResolvedMode): AtlasStats {
  if (mode === "public") return loadPublicSnapshot().stats;
  const db = getReadDb();
  try {
    const repos = getRepos("local");
    return {
      lastScanAt: getMeta(db, "lastScanAt"),
      repoCount: repos.length,
      todoCount: Number(getMeta(db, "todoCount") ?? 0),
      activityCount: Number(getMeta(db, "activityCount") ?? 0),
      publicCount: repos.filter((r) => r.visibility === "public").length,
      privateCount: repos.filter((r) => r.visibility === "private").length,
      forkCount: repos.filter((r) => r.isFork === 1).length,
      needsAttention: repos.filter((r) => r.signals.attention.length > 0).length,
      openP0: (
        db
          .prepare("SELECT count(*) n FROM todos WHERE priority = 'P0' AND status = 'open'")
          .get() as { n: number }
      ).n,
    };
  } finally {
    db.close();
  }
}

let repoCache: RepoWithSignals[] | null = null;

export function getRepos(mode: ResolvedMode): RepoWithSignals[] {
  // Snapshot signals were measured at build time; re-measure against now.
  if (mode === "public") return refreshSignals(loadPublicSnapshot().repos);
  if (repoCache) return repoCache;
  const db = getReadDb();
  try {
    const rows = db.prepare("SELECT * FROM repos").all() as Repo[];
    const todoCounts = db
      .prepare(
        "SELECT repoSlug, count(*) n FROM todos WHERE status = 'open' AND repoSlug IS NOT NULL GROUP BY repoSlug"
      )
      .all() as { repoSlug: string; n: number }[];
    const todoMap = new Map(todoCounts.map((r) => [r.repoSlug, r.n]));
    const result = rows
      .map((r) => ({
        ...r,
        signals: computeSignals(r),
        openTodos: todoMap.get(r.slug) ?? 0,
      }))
      .sort((a, b) => newestFirst(a.lastCommitAt, b.lastCommitAt));
    repoCache = result;
    return result;
  } finally {
    db.close();
  }
}

export function getRepo(mode: ResolvedMode, slug: string): RepoWithSignals | null {
  return getRepos(mode).find((r) => r.slug === slug) ?? null;
}

/**
 * Last AI summary for a repo with its generation date. Reads the snapshot in
 * deployed modes (no DB); an artifact built without dates yields `null` there.
 */
export function getRepoSummary(mode: ResolvedMode, slug: string): RepoSummaryRecord | null {
  if (mode !== "local") {
    const snap = loadPublicSnapshot();
    const text = snap.summaries[slug];
    if (text === undefined) return null;
    return { text, generatedAt: snap.summaryDates?.[slug] ?? null };
  }
  const row = getLatestOutput("repo", slug, "summary");
  return row ? { text: row.output, generatedAt: row.generatedAt ?? null } : null;
}

/** Decision-log cards. Owner-only: the public mode always sees an empty list. */
export function getDecisions(mode: ResolvedMode): Decision[] {
  if (mode === "public") return []; // decisions are never exposed publicly
  const db = getReadDb();
  try {
    return db
      .prepare("SELECT * FROM decisions ORDER BY date DESC")
      .all() as Decision[];
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/**
 * Decision-card files the parser refused, with reasons. Owner-only, same
 * boundary as `getDecisions`: the public mode always sees an empty list.
 */
export function getDecisionSkips(mode: ResolvedMode): DecisionSkip[] {
  if (mode === "public") return [];
  const db = getReadDb();
  try {
    return db
      .prepare("SELECT * FROM decision_skips ORDER BY filename DESC")
      .all() as DecisionSkip[];
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export interface TodoFilters {
  priority?: string;
  status?: string;
  repoSlug?: string;
  kind?: string;
}

export function getTodos(mode: ResolvedMode, filters: TodoFilters = {}): Todo[] {
  if (mode === "public") return []; // todos are never exposed publicly
  const db = getReadDb();
  try {
    const where: string[] = [];
    const params: Record<string, string> = {};
    if (filters.priority) {
      where.push("priority = @priority");
      params.priority = filters.priority;
    }
    if (filters.status) {
      where.push("status = @status");
      params.status = filters.status;
    }
    if (filters.repoSlug) {
      where.push("repoSlug = @repoSlug");
      params.repoSlug = filters.repoSlug;
    }
    if (filters.kind) {
      where.push("kind = @kind");
      params.kind = filters.kind;
    }
    const sql =
      "SELECT * FROM todos" +
      (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
      " ORDER BY createdAt DESC";
    return db.prepare(sql).all(params) as Todo[];
  } finally {
    db.close();
  }
}

export function getActivity(mode: ResolvedMode, limit = 300): ActivityEvent[] {
  if (mode === "public") return loadPublicSnapshot().activity.slice(0, limit);
  const db = getReadDb();
  try {
    return db
      .prepare(`SELECT * FROM activity ORDER BY ${ACTIVITY_NEWEST_FIRST} LIMIT ?`)
      .all(limit) as ActivityEvent[];
  } finally {
    db.close();
  }
}

/**
 * Context cards for the dashboard. Read-only: the UI shows the CACHED freshness.
 * In public mode only `public` cards are exposed.
 */
export function getContextCards(mode: ResolvedMode, project?: string): ContextCard[] {
  if (mode === "public")
    return (loadPublicSnapshot().contextCards ?? []).filter(
      (c) => !project || c.project === project
    );
  const db = getReadDb();
  try {
    return getCards(db, { project }, { recomputeDrift: false, logRead: false });
  } finally {
    db.close();
  }
}

const EMPTY_METRICS: ContextMetrics = {
  totalCards: 0,
  activeCards: 0,
  staleCaught: 0,
  freshness: { fresh: 0, drifted: 0, expired: 0, stale: 0, unverified: 0 },
  tokensSavedEstimate: 0,
  reads: 0,
};

export function getContextMetrics(mode: ResolvedMode): ContextMetrics {
  if (mode === "public") return loadPublicSnapshot().contextMetrics ?? EMPTY_METRICS;
  const db = getReadDb();
  try {
    return getMetrics(db);
  } finally {
    db.close();
  }
}

/**
 * Claude session registry. Never written to the public snapshot (they carry
 * harness ids and internal repo/branch state), so public requests see an empty
 * list. Local mode reads them from the store.
 */
export function getSessions(mode: ResolvedMode): Session[] {
  if (mode === "public") return [];
  const db = getReadDb();
  try {
    return getSessionsFromDb(db);
  } finally {
    db.close();
  }
}

/**
 * Session board — who holds what across the configured trees. Owner-only:
 * session files name unpublished work, so public requests get null (the page
 * shows the OwnerOnly gate before ever calling this).
 */
export function getSessionBoard(mode: ResolvedMode): SessionBoard | null {
  if (mode === "public") return null;
  const db = getReadDb();
  try {
    const raw = getMeta(db, "sessionBoard");
    if (!raw) return null;
    try {
      return JSON.parse(raw) as SessionBoard;
    } catch {
      return null;
    }
  } finally {
    db.close();
  }
}

export function getActivityForRepo(
  mode: ResolvedMode,
  slug: string,
  limit = 30
): ActivityEvent[] {
  if (mode === "public")
    return loadPublicSnapshot()
      .activity.filter((e) => e.repoSlug === slug)
      .slice(0, limit);
  const db = getReadDb();
  try {
    return db
      .prepare(`SELECT * FROM activity WHERE repoSlug = ? ORDER BY ${ACTIVITY_NEWEST_FIRST} LIMIT ?`)
      .all(slug, limit) as ActivityEvent[];
  } finally {
    db.close();
  }
}

/**
 * Claude Code feature-usage rollup. Public requests get the sanitized aggregate;
 * local gets the full rollup with real project names and the recent timeline.
 */
export function getUsage(mode: ResolvedMode): UsageRollup {
  if (mode === "public") return loadPublicSnapshot().usage ?? EMPTY_USAGE;
  const db = getReadDb();
  try {
    const cfg = loadConfig().publicUsageProjects;
    return rollupEvents(getToolEvents(db), {
      public: false,
      publicProjects: cfg.length ? cfg : DEFAULT_PUBLIC_USAGE_PROJECTS,
      now: new Date(),
      recentLimit: 80,
    });
  } finally {
    db.close();
  }
}

/**
 * Token, cost and carried-context analytics. Owner-only end to end: the public
 * mode gets the empty rollup and no table is read; local computes it from the
 * mined rows.
 */
export function getTokens(mode: ResolvedMode): TokenRollup {
  if (mode === "public") return EMPTY_TOKENS;
  const db = getReadDb();
  try {
    return rollupTokens(getUsageRequests(db), getUsageCarry(db), {
      now: new Date(),
      headroomNote: HEADROOM_NOTE,
    });
  } finally {
    db.close();
  }
}

/**
 * When the usage data was last mined from transcripts (null if never).
 *
 * Deployed modes used to return `usage.generatedAt`, which `lib/usage/rollup.ts`
 * sets to the SNAPSHOT BUILD TIME — so the page rendered "scanned <build age>"
 * over events that could be arbitrarily old. They agreed only by coincidence,
 * because nothing had rebuilt the snapshot since the last mine. Read the mining
 * clock out of the freshness block instead, and return null (rendered
 * "unavailable") for an artifact built before that block existed, rather than
 * falling back to the value that caused the defect.
 */
export function getUsageScannedAt(mode: ResolvedMode): string | null {
  if (mode === "public")
    return getFreshness(mode, "usage")?.collectedAt ?? null;
  const db = getReadDb();
  try {
    return getMeta(db, "usageScannedAt");
  } finally {
    db.close();
  }
}

/**
 * Freshness for one section, in whatever mode the request resolved to.
 *
 * Returns null — meaning "unavailable", which the UI must render as such — when
 * the artifact predates the freshness block or the section is unknown. Never
 * substitutes a different clock: a wrong timestamp reads as authoritative,
 * while a missing one reads as missing.
 */
export function getFreshness(
  mode: ResolvedMode,
  section: string
): SectionFreshness | null {
  if (mode === "public") return loadPublicSnapshot().freshness?.[section] ?? null;
  const db = getReadDb();
  try {
    return (
      computeFreshness(db, new Date().toISOString(), { owner: true })[section] ??
      null
    );
  } finally {
    db.close();
  }
}

/**
 * When the artifact being read was built. Null in local mode, where pages read
 * the database directly and there is no artifact standing between them and it.
 */
export function getArtifactBuiltAt(mode: ResolvedMode): string | null {
  if (mode === "public") return loadPublicSnapshot().generatedAt ?? null;
  return null;
}
