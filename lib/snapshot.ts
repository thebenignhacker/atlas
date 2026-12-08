import crypto from "node:crypto";
import fs from "node:fs";
import { getReadDb, getMeta } from "@/lib/db";
import { ownerSnapshotPath, publicSnapshotPath } from "@/lib/paths";
import { loadConfig, type AtlasConfig } from "@/lib/config";
import type Database from "better-sqlite3";
import { computeSignals } from "@/lib/signals";
import { rowToCard, slug, getSessions, type CardRow } from "@/lib/context/store";
import { getMetrics, getMetricsForCards } from "@/lib/context/metrics";
import type {
  ActivityEvent,
  ContextCard,
  ContextMetrics,
  Decision,
  DecisionSkip,
  Repo,
  Session,
  Todo,
} from "@/lib/types";
import type { AtlasStats, RepoWithSignals } from "@/lib/queries";
// Type-only imports: erased at compile time, so this file never pulls the AI
// stack (or the Anthropic SDK) into the runtime bundle. Keeps the snapshot layer
// free of import cycles with lib/ai/*.
import type { DigestResult } from "@/lib/ai/digest";
import type { AICostSummary } from "@/lib/ai/cache";
import type { LearnedItem } from "@/lib/ai/learning";
import type { AIAvailability } from "@/lib/ai/provider";
import { computeFreshness } from "@/lib/freshness";
import { liveSection } from "@/lib/freshness-shared";
import type { SectionFreshness, SnapshotFreshness } from "@/lib/freshness-shared";
import { getToolEvents, getUsageCarry, getUsageRequests } from "@/lib/usage/store";
import { rollupTokens, type TokenRollup } from "@/lib/usage/token-rollup";
import { HEADROOM_NOTE } from "@/lib/usage/headroom";
import { rollupEvents } from "@/lib/usage/rollup";
import { DEFAULT_PUBLIC_USAGE_PROJECTS } from "@/lib/usage/catalog-meta";
import type { UsageRollup } from "@/lib/usage/types";
import { loadRoadmap } from "@/lib/roadmap";
import type { RoadmapItem } from "@/lib/roadmap-shared";
import { loadStrategyDocs } from "@/lib/strategy";
import { ACTIVITY_NEWEST_FIRST, instantOf, newestFirst } from "@/lib/util/date";
import type { StrategyDoc } from "@/lib/strategy-shared";
import type { SessionBoard } from "@/lib/session-board-shared";

// Were module-load constants off process.cwd(): frozen at import time, so any
// entry point that resolved its cwd differently read one file and wrote
// another. Functions now, resolved through the single resolver at call time.
export const snapshotPath = publicSnapshotPath;
export const ownerSnapshotFile = ownerSnapshotPath;

/**
 * Whether a context card may appear in the PUBLIC snapshot. Pure (no I/O) so the
 * exclusion rule is unit-testable in isolation. A card is publishable only when
 * it is public + active AND not sensitive in any of three ways:
 *   - flagged `sensitive` directly (hard never-publish),
 *   - attached to a sensitive repo via repoSlug,
 *   - (defensive) its project name maps to a sensitive repo slug even without a
 *     repoSlug set.
 * `sensitiveSlugs` is the configured `sensitiveRepos` set; the public snapshot
 * also adds the slug of every other clone of a listed repository.
 */
export function isCardPublishable(
  card: ContextCard,
  sensitiveSlugs: Set<string>
): boolean {
  // Normalize both comparison inputs to the same slug form the config set is
  // canonicalized to (see loadConfig) — never compare a raw, possibly mixed-case
  // value against the normalized set, or the exclusion can silently fail open.
  return (
    card.visibility === "public" &&
    card.status === "active" &&
    !card.sensitive &&
    !(card.repoSlug != null && sensitiveSlugs.has(slug(card.repoSlug))) &&
    !sensitiveSlugs.has(slug(card.project))
  );
}

/** The characters the one-letter JSON escapes stand for. `\"`, `\\` and `\/`
 *  stand for the character after the backslash. */
const JSON_ESCAPES: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

/**
 * JSON text with each escape sequence replaced by the character it stands for:
 * `\n` by a newline, `\t` by a tab, `\u0001` by U+0001, `\\` by one backslash.
 *
 * The gate's text checks read the JSON text of the artifact, where an escape
 * is a backslash and a letter. Read as written, the letter joins the token
 * after it: a published `crypto-census-data` at the start of a line was read
 * as `ncrypto-census-data`, after a tab as `tcrypto-census-data`, and refused,
 * while the generator, which redacts the text before it is serialized, read a
 * newline or a tab as the end of a token and kept the name as written. The
 * escapes are read left to right, so the `\\` of an escaped backslash is one
 * character and the letter after it starts the next token.
 */
function unescapeJsonText(text: string): string {
  return text.replace(
    /\\(?:u([0-9a-fA-F]{4})|(.))/g,
    (_escape, hex: string | undefined, c: string) =>
      hex !== undefined ? String.fromCharCode(parseInt(hex, 16)) : (JSON_ESCAPES[c] ?? c)
  );
}

/**
 * The one place a withheld name (a repository's directory name or GitHub name,
 * an identifier of a listed repository, a token of a sensitive card, the
 * system user name) becomes a regular expression source. Every name on the
 * never-publish list is matched as a whole token whatever its first and last
 * character, and the generator's redaction and the gate's checks read names by
 * this one rule.
 *
 * The name is escaped. With `glued` false, a word boundary (`\b`) is put at an
 * end only when the name's character there is a letter, digit or `_` (a
 * character `\b` reads as a word character). At any other end, such as the `.`
 * of `.ops-notes` or the `-` of `ops-notes-`, none is put: `\b` before a `.`
 * that follows a space, or after a `-` that precedes one, never holds, so the
 * name was never found where it stands alone. With `glued` true no boundary is
 * put at either end, and the name is found glued to a word as well.
 *
 * A name with no letter or digit, such as `--`, cannot be matched safely: as a
 * pattern it is found inside every run of dashes or dots. It throws, and the
 * caller stops the build. Callers never pass an empty value, which is not a
 * name and is skipped where it is read.
 *
 * Pure (no I/O).
 */
export function namePattern(name: string, glued: boolean): string {
  if (!/[\p{L}\p{N}]/u.test(name))
    throw new Error(`the name "${name}" cannot be matched as a whole token: it holds no letter or digit`);
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (glued) return esc;
  const start = /^\w/.test(name) ? "\\b" : "";
  const end = /\w$/.test(name) ? "\\b" : "";
  return start + esc + end;
}

/**
 * Whether a hidden (private or fork) repo name actually leaks into published
 * text, and if so as what. Returns the offending token, or null when the name
 * is absent or appears only inside identifiers that are themselves published.
 *
 * `text` is JSON text, as the gate checks the serialized artifact: each escape
 * sequence in it is read as the character it stands for (unescapeJsonText),
 * so an escaped control character is not part of the token after it, and a
 * newline or a tab ends a token, as it does where the generator redacts.
 *
 * A plain `\b${name}\b` test does not work here: `\b` treats `-` as a boundary,
 * so a private `crypto-census` matches inside the PUBLIC `crypto-census-data`
 * and blocks every publish on a repo whose name is already public. Repo names
 * contain `-` and `_`, so the token — not the word — is the right unit.
 *
 * Deliberately NOT weakened into "ignore any hyphenated extension": an
 * unpublished compound like `crypto-census-secrets` still leaks, and only an
 * exact match against something this snapshot publishes on purpose clears it.
 *
 * The name is read by the shared rule (namePattern with glued true), so it is
 * found glued to a word as well.
 *
 * Pure (no I/O) so the boundary can be tested in both directions — that a real
 * mention is caught matters as much as that a public name is not.
 */
export function hiddenNameLeak(
  hiddenName: string,
  text: string,
  publicIdentifiers: Set<string>
): string | null {
  const name = namePattern(hiddenName, true);
  const tokens =
    unescapeJsonText(text).match(new RegExp(`(?<![\\w-])[\\w-]*${name}[\\w-]*(?![\\w-])`, "gi")) ?? [];
  return tokens.find((t) => !publicIdentifiers.has(t.toLowerCase())) ?? null;
}

/**
 * Whether an identifier of a repository listed in `sensitiveRepos` (its slug,
 * its directory name, or `owner/repoName`) occurs in published text, and if so
 * in what token. Returns that token, or null.
 *
 * The identifier is looked for as a word, in any letter case, by the shared
 * rule (namePattern with glued false): `\b` at each end that is a letter,
 * digit or `_`, none at an end such as the `.` of `.ops-notes`. `\b` treats
 * `-` as a boundary, so `vault` is found inside `vault-docs`. Each
 * occurrence is therefore read as the whole token around it, the run of
 * letters, digits, `_` and `-` that hiddenNameLeak uses as its unit, and is
 * not counted when that token, in lower case, is in `cleared`. A token outside
 * `cleared`, such as `vault-secrets`, is counted, and with an empty set every
 * word match is. The gate passes the name, slug and repoName of each published
 * card, less the listed row's own slug, name and repoName, or an empty set.
 * The gate also looks for each distinctive token of a sensitive context card
 * that is not a published card's name, passing the name, slug and repoName of
 * each published card.
 *
 * `text` is JSON text, read as hiddenNameLeak reads it: an escape sequence is
 * the character it stands for, so a word match right after a newline or a tab
 * is found, and the letter of the escape is not part of the token around it.
 *
 * Pure (no I/O) so the boundary can be tested in both directions.
 */
export function listedIdentifierLeak(
  identifier: string,
  text: string,
  cleared: Set<string>
): string | null {
  const name = namePattern(identifier, false);
  const tokens =
    unescapeJsonText(text).match(new RegExp(`(?<![\\w-])[\\w-]*${name}[\\w-]*(?![\\w-])`, "gi")) ?? [];
  return tokens.find((t) => !cleared.has(t.toLowerCase())) ?? null;
}

/**
 * The published repo cards that belong to a repository listed in
 * `sensitiveRepos`, as `[listed slug, published slug]` pairs: each card whose
 * owner and repoName equal, in lower case, those of a listed row. Each clone
 * directory has a slug of its own, so a clone of a listed repository can carry
 * none of the listed row's identifiers; this compares the repository instead.
 * A row with a null owner or a null repoName matches nothing.
 *
 * Pure (no I/O) so the gate's check can be tested with a card the generator
 * never publishes.
 */
export function sensitiveRepoClones(
  listed: { slug: string; owner: string | null; repoName: string | null }[],
  published: { slug: string; owner: string | null; repoName: string | null }[]
): [string, string][] {
  const out: [string, string][] = [];
  for (const l of listed) {
    if (l.owner === null || l.repoName === null) continue;
    for (const p of published) {
      if (
        p.owner !== null &&
        p.repoName !== null &&
        p.owner.toLowerCase() === l.owner.toLowerCase() &&
        p.repoName.toLowerCase() === l.repoName.toLowerCase()
      )
        out.push([l.slug, p.slug]);
    }
  }
  return out;
}

/**
 * Distinctive tokens to scrub from public free text when they originate in
 * sensitive content (a sensitive card's subject/claim/detail). A token counts
 * as distinctive — and therefore redactable/assertable — when it's long enough
 * or carries a separator (`-_./`), e.g. `prod-db-pw`, an internal hostname, a
 * key name. Short common words ("auth", "prod") are skipped so the public demo
 * isn't redacted to noise; the same heuristic governs repo-name redaction.
 * A token with no letter or digit, such as `-----`, is not one: it names
 * nothing, and namePattern cannot read it, so a card's text never stops the
 * build. Exported so the snapshot gate re-derives the identical set
 * independently.
 */
export function distinctiveTokens(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const tok of text.split(/[^\w.\-/]+/)) {
    if (!tok || !/[A-Za-z0-9]/.test(tok)) continue;
    if (tok.length >= 5 && (tok.length >= 12 || /[-_./]/.test(tok))) out.push(tok);
  }
  return out;
}

export interface PublicSnapshot {
  generatedAt: string;
  stats: AtlasStats;
  repos: RepoWithSignals[];
  activity: ActivityEvent[];
  summaries: Record<string, string>;
  /**
   * When each entry in `summaries` was generated (ISO), keyed the same way.
   * Absent on artifacts built before this existed, and a key may be missing
   * where the row had no date; the repo page does not show an undated summary.
   */
  summaryDates?: Record<string, string>;
  /** Only `public` cards, with provenance/verify/paths stripped and names redacted. */
  contextCards: ContextCard[];
  /** Aggregate counts only — safe to publish, leak nothing per-card. */
  contextMetrics: ContextMetrics;
  /**
   * Claude Code feature-usage rollup. Aggregates only — no raw events, no
   * cwd/branch/paramKeys, projects bucketed to the allowlist. Built from the
   * mined tool_events but deliberately omits every owner-only field.
   */
  usage: UsageRollup;
  /**
   * Per-section data age. Carries the COLLECTION time of each section, which is
   * not the same clock as `generatedAt` above (the build time) — conflating the
   * two is exactly how a dead collector rendered as "scanned just now". Absent
   * on artifacts built before this existed; readers must render that as
   * unavailable rather than assume freshness. See lib/freshness.ts.
   */
  freshness: SnapshotFreshness;
}

/** Resolve the public usage-project allowlist (config override or default). */
function usageProjects(configList: string[]): string[] {
  return configList.length ? configList : DEFAULT_PUBLIC_USAGE_PROJECTS;
}

/**
 * Strip everything machine- or command-specific from a context card before it
 * can appear in the public demo: source paths, the verify command, drift paths,
 * the origin session. Free text is redacted by the caller. What remains is the
 * claim, its freshness, and when it was verified — the showcase, not the guts.
 */
/** Blank absolute filesystem paths embedded in free text (e.g. a claim that
 *  mentions "/Users/me/proj/x"). The snapshot gate greps for these too and
 *  fails closed; stripping here makes the sanitizer self-sufficient so the gate
 *  is a second line of defense, not the only one. */
function stripPaths(s: string | null): string | null {
  if (!s) return s;
  return s.replace(
    /(?:\/(?:Users|home|root|var|tmp|opt|mnt|private|srv)\/[^\s)'"]+)/g,
    "[path]"
  );
}

function sanitizeCard(
  card: ContextCard,
  redact: (s: string | null) => string | null
): ContextCard {
  const clean = (s: string | null) => stripPaths(redact(s));
  return {
    ...card,
    claim: clean(card.claim) ?? "",
    detail: clean(card.detail),
    subject: clean(card.subject) ?? card.subject,
    provenance: [],
    verifyCommand: null,
    verifyCheckedAt: null,
    driftedPaths: [],
    originSessionId: null,
    repoSlug: null,
  };
}

/**
 * The owner snapshot is a SUPERSET of the public snapshot: full unsanitized data
 * (all repos with paths, private repos, forks), plus todos, the cached AI digest,
 * usage cost, and recorded feedback. It is NEVER committed (gitignored); it ships
 * to the login-gated owner deployment via the Vercel CLI upload, never via git.
 */
export interface OwnerSnapshot {
  generatedAt: string;
  stats: AtlasStats;
  repos: RepoWithSignals[];
  activity: ActivityEvent[];
  summaries: Record<string, string>;
  /** Generation date per summary; same contract as `PublicSnapshot.summaryDates`. */
  summaryDates?: Record<string, string>;
  todos: Todo[];
  /**
   * Decision-log cards from `<todoDir>/decisions/` (Autonomy Doctrine
   * Amendment 1): auto-adopted recommendations and actions queued for a person.
   * Owner-only — the same boundary as todos; the public snapshot's verifier
   * asserts this section's absence.
   */
  decisions: Decision[];
  /**
   * Card files the strict decisions parser refused, with the reason. Owner-only
   * like `decisions`; the public verifier asserts this section's absence too.
   */
  decisionSkips: DecisionSkip[];
  /** Latest cached portfolio digest, or null if none was ever generated. */
  digest: DigestResult | null;
  cost: AICostSummary;
  feedback: LearnedItem[];
  /** AI availability captured at generation time (the host has no API key). */
  ai: AIAvailability;
  /** All context cards, unredacted (owner deployment is password-gated). */
  contextCards: ContextCard[];
  contextMetrics: ContextMetrics;
  /** Claude session registry — owner-only, never in the public snapshot. */
  sessions: Session[];
  /**
   * Session board: who holds what across the configured trees, from
   * .claude-sessions/ files. Owner-only — session files name unpublished work
   * and internal defects, the same boundary as todos. Null when a scan has
   * never derived one.
   */
  sessionBoard: SessionBoard | null;
  /** Feature-usage rollup, full detail (real project names, recent raw events). */
  usage: UsageRollup;
  /**
   * Token, cost and carried-context analytics per session and repo. Owner-only:
   * session ids, repo names and file paths; the public verifier asserts absence.
   */
  tokens: TokenRollup;
  /** Per-section data age — see PublicSnapshot.freshness and lib/freshness.ts. */
  freshness: SnapshotFreshness;
  /**
   * Roadmap items parsed from the local `<todoDir>/roadmap/*.md` files. Owner-only
   * (never in the public snapshot) — the host has no filesystem to read them from,
   * so they are baked in here. On the deployed host the board is read-only; edits
   * write markdown files and are local-mode only (see app/api/roadmap/route.ts).
   */
  roadmap: RoadmapItem[];
  /**
   * Strategy docs parsed from the `strategyDocs` markdown files. Owner-only
   * (fundraising content — never in the public snapshot), baked in for the same
   * reason as roadmap: the deployed host has no filesystem to read them from.
   */
  strategy: StrategyDoc[];
}

/**
 * Sanitize a repo for public display. Removes everything tied to the local
 * machine or private working state:
 *  - absolute file path (reveals username / machine layout)
 *  - remoteUrl (may carry an SSH host alias or an embedded token; the UI
 *    rebuilds the GitHub link from owner/repoName instead)
 *  - lastCommitSha (not shown publicly; avoids leaking internal refs)
 *  - dirty / ahead / behind (local, unpublished working state)
 *  - branch (the clone's checked-out branch: local working state named by whoever last ran git checkout; defaultBranch is the GitHub-public fact)
 *  - linked todo count (todos are hidden from the public entirely)
 * Keeps only facts that are already public on GitHub.
 */
function sanitizeRepo(repo: RepoWithSignals): RepoWithSignals {
  const cleaned: Repo = {
    ...repo,
    path: "",
    remoteUrl: null,
    branch: null,
    lastCommitSha: null,
    dirty: 0,
    ahead: 0,
    behind: 0,
  };
  return {
    ...cleaned,
    signals: computeSignals(cleaned),
    openTodos: 0,
  };
}

/** A commit time as milliseconds since the epoch (instantOf, lib/util/date). */
const commitInstant = (at: string | null): number => instantOf(at);

/** An activity event's id: the md5 of published values, as the scan writes ids. */
const md5 = (s: string): string => crypto.createHash("md5").update(s).digest("hex");

/** The commit sha an activity event's meta records ({"sha": ...}), or null. */
function metaSha(meta: string | null): string | null {
  if (meta === null) return null;
  try {
    const parsed: unknown = JSON.parse(meta);
    if (typeof parsed !== "object" || parsed === null) return null;
    const sha = (parsed as { sha?: unknown }).sha;
    return typeof sha === "string" && sha !== "" ? sha : null;
  } catch {
    return null;
  }
}

/**
 * Build the public snapshot from the full local database. Includes ONLY public,
 * non-fork repos. Private repos, forks, todos, and local paths never appear.
 * Run locally via `npm run snapshot`; the result is safe to commit and deploy.
 */
export function generatePublicSnapshot(source?: {
  db: Database.Database;
  config: AtlasConfig;
}): PublicSnapshot {
  // Given a source, the build reads only its store and config and leaves the
  // store open: the caller owns it. Without one it opens and closes the store
  // the resolver names and reads the loaded config, as before.
  const db = source ? source.db : getReadDb();
  try {
    const config = source ? source.config : loadConfig();
    const allow = config.publicOwners;
    if (allow.length === 0) {
      console.warn(
        "atlas: publicOwners is empty — ALL public repos will be published. Set publicOwners in atlas.config.json to scope the demo to specific orgs/users."
      );
    }
    // GitHub answers for an owner spelled in another letter case (OPENA2A-ORG
    // for opena2a-org) and reports its own spelling, which the scan records in
    // place of the remote's. Compare lowercased, so an entry spelled like the
    // remote still matches and only a change of owner, not of spelling,
    // decides whether a repo is published.
    const allowedOwners = new Set(allow.map((o) => o.toLowerCase()));
    // SENSITIVE repos are a hard never-publish: dropped here even when the repo
    // is GitHub-public. We also resolve their names so cards/text that reference
    // them by slug OR name can be excluded/redacted below. Fail-closed: the
    // snapshot gate (scripts/snapshot.ts) re-derives this set and aborts if any
    // sensitive identifier survives into the output.
    const sensitiveSlugs = new Set(config.sensitiveRepos);
    const rows = db.prepare("SELECT * FROM repos").all() as Repo[];
    // Every name a listed repository goes by: its directory name and its
    // GitHub name (repoName), each with the slug of its row. A null or empty
    // repoName is not a name and adds nothing (filtered below).
    const sensitiveRepoNames = rows
      .filter((r) => sensitiveSlugs.has(r.slug))
      .flatMap((r) => [
        { slug: r.slug, name: r.name },
        { slug: r.slug, name: r.repoName ?? "" },
      ]);
    // The GitHub repository a row is a clone of: owner and repoName in lower
    // case, or null when either is unknown.
    const repoKey = (r: Repo): string | null =>
      r.owner === null || r.repoName === null
        ? null
        : JSON.stringify([r.owner.toLowerCase(), r.repoName.toLowerCase()]);
    // A listed slug withholds its GitHub repository, not only that one clone.
    // Each clone directory has a slug of its own, so another clone of a listed
    // repository can carry none of the listed identifiers, and dropping the
    // listed slug alone would leave that clone as the repository's card. Every
    // row with the owner and repoName of a listed row is dropped as well.
    const sensitiveRepoKeys = new Set(
      rows
        .filter((r) => sensitiveSlugs.has(r.slug))
        .map(repoKey)
        .filter((k): k is string => k !== null)
    );
    const ofSensitiveRepo = (r: Repo): boolean => {
      const key = repoKey(r);
      return key !== null && sensitiveRepoKeys.has(key);
    };
    // The slugs whose context cards are withheld: each listed slug, and the slug
    // of every other clone of a listed repository. A card names one clone by its
    // repoSlug (or by a project name equal to that slug), and the published card
    // drops that link, so a card on another clone would otherwise be published.
    const withheldSlugs = new Set([
      ...sensitiveSlugs,
      ...rows.filter(ofSensitiveRepo).map((r) => slug(r.slug)),
    ]);
    const publishableRows = rows.filter(
      (r) =>
        r.visibility === "public" &&
        r.isFork !== 1 &&
        !sensitiveSlugs.has(r.slug) &&
        !ofSensitiveRepo(r) &&
        (allow.length === 0 ||
          (r.owner !== null && allowedOwners.has(r.owner.toLowerCase())))
    );
    // One card per GitHub repository. The scan records each directory it finds
    // holding a .git as a repo of its own, so a second clone of a repository (a
    // worktree or scratch checkout) is a second row with the same owner and
    // repoName, and publishing both shows the repository twice and counts it
    // twice. Rows are grouped by owner and repoName, compared in lower case, and
    // each group publishes one card, built on the row of one clone (its slug is
    // the card's URL): the row whose name equals its repoName in lower case (the
    // clone in the directory named after the repository), else the row with the
    // newest lastCommitAt, else the row with the smallest slug. The card's last
    // commit (lastCommitAt, lastCommitSha, lastCommitMsg) and commitCount30d are
    // those of the group's row with the newest lastCommitAt (on a tie the card's
    // own row, then the smallest slug), so a newer commit in another clone is not
    // hidden behind the clone in the named directory. lastCommitAt is compared
    // as an instant (commitInstant), a null lowest. A row with a null owner or a
    // null repoName is in no group and is published as it is.
    const inNamedDir = (r: Repo): boolean =>
      r.repoName !== null && r.name.toLowerCase() === r.repoName.toLowerCase();
    const keptOver = (a: Repo, b: Repo): boolean => {
      if (inNamedDir(a) !== inNamedDir(b)) return inNamedDir(a);
      const at = commitInstant(a.lastCommitAt);
      const bt = commitInstant(b.lastCommitAt);
      if (at !== bt) return at > bt;
      return a.slug < b.slug;
    };
    const clonesByRepo = new Map<string, Repo[]>();
    for (const r of publishableRows) {
      const key = repoKey(r);
      if (key === null) continue;
      const clones = clonesByRepo.get(key);
      if (clones === undefined) clonesByRepo.set(key, [r]);
      else clones.push(r);
    }
    // The card of each publishable row, by the row's slug: the row itself when
    // it is in no group, else its group's card. The activity feed below files
    // each clone's events under this card.
    const cardOf = new Map<string, Repo>();
    for (const r of publishableRows) if (repoKey(r) === null) cardOf.set(r.slug, r);
    for (const clones of clonesByRepo.values()) {
      const kept = clones.reduce((k, r) => (keptOver(r, k) ? r : k));
      const newest = clones.reduce((n, r) => {
        const rt = commitInstant(r.lastCommitAt);
        const nt = commitInstant(n.lastCommitAt);
        if (rt !== nt) return rt > nt ? r : n;
        if (r === kept || n === kept) return kept;
        return r.slug < n.slug ? r : n;
      });
      const card: Repo = {
        ...kept,
        lastCommitAt: newest.lastCommitAt,
        lastCommitSha: newest.lastCommitSha,
        lastCommitMsg: newest.lastCommitMsg,
        commitCount30d: newest.commitCount30d,
      };
      for (const r of clones) cardOf.set(r.slug, card);
    }
    const publicRepos = publishableRows.flatMap((r) => {
      const card = cardOf.get(r.slug);
      return card !== undefined && card.slug === r.slug ? [card] : [];
    });
    const slugs = new Set(publicRepos.map((r) => r.slug));

    // Redact distinctive private/fork repo names from free text. Public commit
    // messages occasionally reference private repos by name (e.g. "import from
    // aim-roadmap"); Atlas must not surface those names even though git history
    // already does. Generic short names are skipped (they collide with English).
    // Each hidden row goes by its directory name and, when it differs, by its
    // GitHub name (repoName): a clone in a directory named otherwise is still
    // named on GitHub, and in commit messages, by its repoName.
    const hidden = (
      db
        .prepare("SELECT slug, name, repoName FROM repos WHERE visibility != 'public' OR isFork = 1")
        .all() as { slug: string; name: string; repoName: string | null }[]
    ).flatMap((h) =>
      h.repoName && h.repoName.toLowerCase() !== h.name.toLowerCase()
        ? [
            { slug: h.slug, name: h.name },
            { slug: h.slug, name: h.repoName },
          ]
        : [{ slug: h.slug, name: h.name }]
    );
    const publicNameSet = new Set(publicRepos.map((r) => r.name));
    // Distinctive tokens from SENSITIVE cards' own text. A sensitive card never
    // ships, but its claim could be quoted verbatim inside a publishable card
    // (the owner authors both); scrub those tokens so the secret can't leak by
    // cross-reference. A card on any clone of a listed repository counts as
    // sensitive here. The gate re-derives the same set and fails closed.
    const isSensitiveCard = (c: ContextCard): boolean =>
      c.sensitive ||
      (c.repoSlug != null && withheldSlugs.has(slug(c.repoSlug))) ||
      withheldSlugs.has(slug(c.project));
    const sensitiveCardRows = (
      db
        .prepare("SELECT * FROM context_cards WHERE status = 'active'")
        .all() as CardRow[]
    )
      .map(rowToCard)
      .filter(isSensitiveCard);
    const sensitiveCardTokens = sensitiveCardRows.flatMap((c) => [
      ...distinctiveTokens(c.subject),
      ...distinctiveTokens(c.claim),
      ...distinctiveTokens(c.detail),
    ]);
    // Redact hidden (private/fork) repo names AND sensitive repo names. A
    // sensitive repo may be GitHub-public, so it won't appear in `hidden`; add
    // its names (directory name and repoName) explicitly so any cross-reference
    // in another repo's text is scrubbed. Sensitive names are redacted
    // regardless of the distinctiveness heuristic — they are an explicit
    // never-publish. A hidden repoName takes a directory name's steps: left out
    // when it is a published directory name, then the length rule.
    const hiddenRedactRows = hidden.filter(
      ({ name: n }) =>
        !publicNameSet.has(n) &&
        n.length >= 5 &&
        (n.length >= 12 || /[-_]/.test(n))
    );
    const hiddenRedactNames = new Set(hiddenRedactRows.map((h) => h.name));
    const sensitiveRedactRows = sensitiveRepoNames.filter(
      ({ name: n }) => n && !publicNameSet.has(n)
    );
    // A repository's name that the shared rule cannot read (one with no letter
    // or digit, such as `--`) stops the build: it cannot be redacted without
    // matching every run of dashes or dots, nor checked by the gate.
    for (const { slug: s, name: n } of [...hiddenRedactRows, ...sensitiveRedactRows]) {
      try {
        namePattern(n, false);
      } catch {
        throw new Error(
          `repository "${s}": the name "${n}" cannot be matched as a whole token (it holds no letter or digit)`
        );
      }
    }
    const redactNames = Array.from(
      new Set([
        ...hiddenRedactNames,
        ...sensitiveRedactRows.map((r) => r.name),
        ...sensitiveCardTokens.filter((t) => !publicNameSet.has(t)),
      ])
    );
    // A hidden name is matched with no word boundary, as the gate's hidden-name
    // check (hiddenNameLeak) reads it, so it is found glued to a word as well:
    // crypto-census inside mycrypto-census or crypto-censusx. Matched as a word,
    // those tokens were kept as written and the gate refused the snapshot. A
    // sensitive name or card token is matched as a word, as the gate's
    // listed-identifier check (listedIdentifierLeak) reads it, unless it holds
    // a character other than a letter, digit, `_` or `-`, such as the `.` of a
    // hostname. Such a name spans more than one token (below). Glued to a word,
    // as in xcrypto-census01.db.internal, it is not found as a word, and the
    // hidden name in it, crypto-census, stands for its first token only, so
    // such a name is matched with no word boundary as well.
    // Every name becomes a pattern by the shared rule (namePattern), which puts
    // a word boundary only at an end that is a letter, digit or `_`, so a name
    // that begins with `.` or ends with `-` is still found where it stands.
    const redactRes = redactNames.map((n) => {
      const glued = hiddenRedactNames.has(n) || /[^\w-]/.test(n);
      return new RegExp(namePattern(n, glued), "gi");
    });
    // `\b` treats `-` as a boundary, so a name is also found inside a longer
    // token: vault inside vault-docs or vault-docs-v2. Each match therefore
    // stands for its whole token, the run of letters, digits, `_` and `-`
    // around it, and matches whose tokens meet are one token. The whole token
    // is replaced with [private]: a marker for the name alone, [private]-docs-v2
    // beside a published card's vault-docs, would spell out the redacted name.
    // A token that is, in lower case, the name, slug or repoName of a published
    // card is left as written, since it is in the artifact anyway as the
    // card's own. The gate's hidden-name check and its check of the tokens of
    // sensitive cards clear tokens against the same set, and its
    // listed-identifier check against it less the listed repository's own
    // slug, name and repoName, or against none for a row GitHub did not answer
    // for (scripts/snapshot.ts). A match stands for the token it lies in, or,
    // for a name that holds another character, the tokens it spans and what is
    // between them. The matches of every name are found in the text as given,
    // and their tokens are replaced in one pass over it. Replaced name by name,
    // the [private] of one name split a token another name stands for:
    // crypto-census, replaced first, left [private].db.internal of the
    // sensitive card token crypto-census01.db.internal, which was then not
    // found, and the token census01.db was split the same way in
    // mycrypto-census01.db.
    const publishedIdentifiers = new Set(
      publicRepos
        .flatMap((r) => [r.name, r.slug, r.repoName])
        .filter((s): s is string => !!s)
        .map((s) => s.toLowerCase())
    );
    const tokenChar = /[\w-]/;
    const redactTokens = (text: string, res: RegExp[]): string => {
      // The matches of every name, in the order of the index they start at.
      const matches = res
        .flatMap((re) => Array.from(text.matchAll(re)))
        .sort((a, b) => a.index - b.index);
      let out = "";
      let copied = 0; // text before this index is in `out`
      let start = -1; // the open token is text[start, end); none while -1
      let end = -1;
      const close = (): void => {
        const token = text.slice(start, end);
        out += text.slice(copied, start);
        out += publishedIdentifiers.has(token.toLowerCase()) ? token : "[private]";
        copied = end;
      };
      for (const m of matches) {
        let stop = m.index + m[0].length;
        if (start !== -1 && m.index <= end) {
          // In the open token, or right after it: the same token.
          if (stop > end) {
            while (stop < text.length && tokenChar.test(text[stop])) stop++;
            end = stop;
          }
          continue;
        }
        if (start !== -1) close();
        start = m.index;
        while (start > copied && tokenChar.test(text[start - 1])) start--;
        while (stop < text.length && tokenChar.test(text[stop])) stop++;
        end = stop;
      }
      if (start !== -1) close();
      return out + text.slice(copied);
    };
    const redact = (s: string | null): string | null => (s ? redactTokens(s, redactRes) : s);

    const repos: RepoWithSignals[] = publicRepos
      .map((r) =>
        sanitizeRepo({
          ...r,
          lastCommitMsg: redact(r.lastCommitMsg),
          description: redact(r.description),
          signals: computeSignals(r),
          openTodos: 0,
        })
      )
      .sort((a, b) => newestFirst(a.lastCommitAt, b.lastCommitAt));

    // One instant for the whole artifact: `generatedAt` and every section's
    // `builtAt` must be the same clock reading, or comparing them later reports
    // drift that is really just two `new Date()` calls. It is also the scan
    // time of every published activity event.
    const builtAt = new Date().toISOString();

    // The public activity list is a projection. The events of publishable
    // clones are selected first and the limit applies to those, so rows of
    // clones that are not published cannot push a published repository's
    // events out of the list. Each event is then built field by field from
    // values the list itself shows, never by copying the store's row: the slug
    // is the card's, the title is redacted, the meta is the short sha and the
    // card's name (or none when the row records no sha), the id is derived
    // from the card's slug and that sha (from the card's slug, the type, the
    // title and the time when there is no sha), and the scan time is the build
    // time. The scan writes an event per commit per clone
    // (lib/scanners/activity.ts), so a commit two clones hold can be in the
    // table twice: an event whose meta names a sha already published for the
    // same card, with the same type, time and title, is dropped, and the card's
    // own clone's event is the copy kept.
    const activity: ActivityEvent[] = [];
    const commitIndex = new Map<string, number>();
    const activityRows = db
      .prepare(
        `SELECT repoSlug, type, title, ts, meta FROM activity
         WHERE repoSlug IN (SELECT value FROM json_each(?))
         ORDER BY ${ACTIVITY_NEWEST_FIRST} LIMIT 4000`
      )
      .all(JSON.stringify([...cardOf.keys()])) as {
      repoSlug: string;
      type: ActivityEvent["type"];
      title: string | null;
      ts: string;
      meta: string | null;
    }[];
    for (const e of activityRows) {
      const card = cardOf.get(e.repoSlug);
      if (card === undefined) continue;
      const own = e.repoSlug === card.slug;
      const storedSha = metaSha(e.meta);
      const title = redact(e.title) ?? "";
      const meta =
        storedSha === null
          ? null
          : redact(JSON.stringify({ sha: storedSha.slice(0, 8), repo: card.name }));
      // The sha as the published meta shows it.
      const sha = metaSha(meta);
      const id =
        sha === null
          ? md5(JSON.stringify([card.slug, e.type, title, e.ts]))
          : md5(`${card.slug}:${sha}`);
      const event: ActivityEvent = {
        id,
        repoSlug: card.slug,
        type: e.type,
        title,
        ts: e.ts,
        meta,
        scannedAt: builtAt,
      };
      if (sha === null) {
        activity.push(event);
        continue;
      }
      const commit = JSON.stringify([card.slug, e.type, sha, e.ts, e.title]);
      const at = commitIndex.get(commit);
      if (at === undefined) {
        commitIndex.set(commit, activity.length);
        activity.push(event);
      } else if (own) {
        activity[at] = event;
      }
    }

    // AI summaries only for public repos (redacted as well).
    const summaries: Record<string, string> = {};
    const summaryDates: Record<string, string> = {};
    const sumRows = db
      .prepare(
        "SELECT entityId, output, generatedAt FROM ai_outputs WHERE entityType = 'repo' AND task = 'summary'"
      )
      .all() as { entityId: string; output: string; generatedAt: string | null }[];
    for (const s of sumRows) {
      if (!slugs.has(s.entityId)) continue;
      summaries[s.entityId] = redact(s.output) ?? "";
      if (s.generatedAt) summaryDates[s.entityId] = s.generatedAt;
    }

    const stats: AtlasStats = {
      lastScanAt: new Date().toISOString(),
      repoCount: repos.length,
      todoCount: 0,
      activityCount: activity.length,
      publicCount: repos.length,
      privateCount: 0,
      forkCount: 0,
      needsAttention: repos.filter((r) => r.signals.attention.length > 0).length,
      openP0: 0,
    };

    // Only public, active, NON-sensitive cards reach the demo. The sensitive
    // exclusion is enforced in code (not just SQL): drop cards flagged
    // sensitive, cards under a sensitive repo (by the slug of any of its
    // clones), and, defensively, cards whose project name maps to one of those
    // slugs even without a repoSlug set. Fail-closed: the snapshot gate
    // re-checks this independently.
    const eligible = (db
      .prepare(
        "SELECT * FROM context_cards WHERE visibility = 'public' AND status = 'active'"
      )
      .all() as CardRow[])
      .map(rowToCard)
      .filter((c) => isCardPublishable(c, withheldSlugs));
    const contextCards = eligible.map((c) => sanitizeCard(c, redact));
    // Metrics derived from EXACTLY the published cards, so the counts can never
    // disclose the existence of a private or sensitive card filtered out above
    // (and the gate's count-match assertion holds by construction).
    const contextMetrics = getMetricsForCards(db, eligible);

    // Feature usage: PUBLIC rollup. Built from the mined events but the public
    // path drops cwd/branch/paramKeys (never serialized), buckets non-allowlisted
    // projects into "other", truncates timestamps to date-only, and reuses the
    // same `redactNames` set to scrub private identifiers from feature names.
    const usage = rollupEvents(getToolEvents(db), {
      public: true,
      publicProjects: usageProjects(config.publicUsageProjects),
      redactNames,
      now: new Date(),
    });

    // Freshness for the PUBLIC artifact is re-derived from the published arrays,
    // never taken from the database totals. `max(updatedAt)` over every card, or
    // over private repos, would disclose activity on rows this snapshot exists to
    // withhold — a freshness block is still a side channel.
    const base = computeFreshness(db, builtAt, { owner: false });
    const freshness: SnapshotFreshness = {
      repos: publishedSection(base.repos, repos.map((r) => r.lastCommitAt), repos.length),
      activity: publishedSection(base.activity, activity.map((a) => a.ts), activity.length),
      // Context has no separate collector — the last card write IS the last
      // collection — so its `collectedAt` must be re-derived from the PUBLISHED
      // cards too. Left at the database-wide max it would disclose the minute a
      // private card was last touched, which is precisely what withholding the
      // card is meant to prevent.
      context: sameClock(
        publishedSection(
          base.context,
          contextCards.map((c) => c.updatedAt),
          contextCards.length
        )
      ),
      // Derived from the dates the rollup ITSELF publishes
      // (`features[].lastUsed`, already date-only) rather than from a fallback
      // to the collector's clock.
      //
      // Honest about what this does and does not buy: the public rollup
      // aggregates EVERY event, bucketing non-allowlisted projects into "other",
      // so this max equals the database-wide max date either way. It discloses
      // nothing new — that same date already ships as `features[].lastUsed` —
      // and the point here is structural: no section reaches for a clock derived
      // from rows it did not publish, so the pattern cannot rot into a leak the
      // way the fallback did for repos, activity and context.
      //
      // toDateOnly still applies, because `collectedAt` comes from the mining
      // clock at full precision and the rollup gave that precision up.
      usage: toDateOnly(
        publishedSection(
          base.usage,
          usage.features.map((f) => f.lastUsed),
          usage.totals.events
        )
      ),
    };

    return {
      generatedAt: builtAt,
      stats,
      repos,
      activity,
      summaries,
      summaryDates,
      contextCards,
      contextMetrics,
      usage,
      freshness,
    };
  } finally {
    if (!source) db.close();
  }
}

/**
 * Re-key a section's data age and size to what actually got published, and DROP
 * the collector's note.
 *
 * `note` is free text a collector composes from whatever it was looking at —
 * scan roots, transcript roots, and counts taken over the WHOLE database
 * (including private repos and private projects). It is the only published field
 * that never passes through `redact()`, and path-stripping it is not enough: the
 * sanitizer's root alphabet and the gate's differ, so `/Volumes/...`,
 * `/data/...` and `/media/...` escape both. Rather than keep two alphabets in
 * sync forever, the public artifact carries no note at all — status and the
 * clocks are what a public reader needs, and the operational prose stays owner-
 * side where it is useful.
 */
function publishedSection(
  base: SectionFreshness,
  timestamps: (string | null)[],
  count: number
): SectionFreshness {
  const present = timestamps.filter((t): t is string => !!t);
  return {
    ...base,
    // No fallback to the collector's database-wide clock. When no PUBLISHED row
    // carries a timestamp the honest answer is "none", not the write time of
    // whichever private or sensitive row happened to be newest.
    // The latest INSTANT, not the text maximum: commit times carry the
    // committer's UTC offset, so the larger string need not be the later time.
    dataAt:
      count === 0 || !present.length
        ? null
        : present.reduce((a, b) => (instantOf(b) > instantOf(a) ? b : a)),
    count,
    status: count === 0 && base.status === "ok" ? "empty" : base.status,
    note: null,
  };
}

/**
 * Collapse a collector-less section's two clocks onto the published one. Only
 * valid where the write IS the collection (context cards): there is no separate
 * "looking" step whose age could differ, so keeping a second, database-wide
 * value would add no information and disclose private write timing.
 */
function sameClock(f: SectionFreshness): SectionFreshness {
  return { ...f, collectedAt: f.dataAt };
}

/** Truncate a section's clocks to date-only, matching public rollup precision. */
function toDateOnly(f: SectionFreshness): SectionFreshness {
  const day = (s: string | null) => (s ? s.slice(0, 10) : null);
  return { ...f, dataAt: day(f.dataAt), collectedAt: day(f.collectedAt) };
}

let snapshotCache: PublicSnapshot | null = null;

/** Load the deployed public snapshot (used when ATLAS_MODE=public). */
export function loadPublicSnapshot(): PublicSnapshot {
  if (snapshotCache) return snapshotCache;
  if (!fs.existsSync(publicSnapshotPath())) {
    throw new Error(
      "atlas: public-snapshot.json not found. Run `npm run snapshot` to generate it."
    );
  }
  snapshotCache = JSON.parse(fs.readFileSync(publicSnapshotPath(), "utf8")) as PublicSnapshot;
  return snapshotCache;
}

/**
 * Build the FULL owner snapshot from the local database. Unlike the public
 * snapshot, nothing is sanitized or redacted; this is the owner's complete view
 * (all repos, paths, private repos, todos, digest, feedback). Run locally via
 * `npm run snapshot:owner`; the result is gitignored and uploaded only to the
 * login-gated owner deployment.
 *
 * The AI availability cannot be derived on the read-only host (no API key there),
 * so the caller captures it locally at generation time and passes it in.
 */
export function generateOwnerSnapshot(ai: AIAvailability): OwnerSnapshot {
  const db = getReadDb();
  try {
    const repoRows = db.prepare("SELECT * FROM repos").all() as Repo[];
    const todoCounts = db
      .prepare(
        "SELECT repoSlug, count(*) n FROM todos WHERE status = 'open' AND repoSlug IS NOT NULL GROUP BY repoSlug"
      )
      .all() as { repoSlug: string; n: number }[];
    const todoMap = new Map(todoCounts.map((r) => [r.repoSlug, r.n]));
    const repos: RepoWithSignals[] = repoRows
      .map((r) => ({
        ...r,
        signals: computeSignals(r),
        openTodos: todoMap.get(r.slug) ?? 0,
      }))
      .sort((a, b) => newestFirst(a.lastCommitAt, b.lastCommitAt));

    const todos = db
      .prepare("SELECT * FROM todos ORDER BY createdAt DESC")
      .all() as Todo[];

    const decisions = db
      .prepare("SELECT * FROM decisions ORDER BY date DESC")
      .all() as Decision[];

    const decisionSkips = db
      .prepare("SELECT * FROM decision_skips ORDER BY filename DESC")
      .all() as DecisionSkip[];

    const activity = db
      .prepare(`SELECT * FROM activity ORDER BY ${ACTIVITY_NEWEST_FIRST} LIMIT 4000`)
      .all() as ActivityEvent[];

    const summaries: Record<string, string> = {};
    const summaryDates: Record<string, string> = {};
    const sumRows = db
      .prepare(
        "SELECT entityId, output, generatedAt FROM ai_outputs WHERE entityType = 'repo' AND task = 'summary'"
      )
      .all() as { entityId: string; output: string; generatedAt: string | null }[];
    for (const s of sumRows) {
      summaries[s.entityId] = s.output;
      if (s.generatedAt) summaryDates[s.entityId] = s.generatedAt;
    }

    // Latest cached portfolio digest (most recently generated row). Stored
    // content-hash isn't needed here: the owner deployment cannot regenerate
    // (read-only host), so it always shows the last digest the owner produced.
    const digestRow = db
      .prepare(
        "SELECT output, model, generatedAt, promptTokens, completionTokens FROM ai_outputs WHERE entityType = 'portfolio' AND task = 'digest' ORDER BY generatedAt DESC LIMIT 1"
      )
      .get() as
      | {
          output: string;
          model: string;
          generatedAt: string;
          promptTokens: number;
          completionTokens: number;
        }
      | undefined;
    const digest: DigestResult | null = digestRow
      ? {
          text: digestRow.output,
          model: digestRow.model,
          generatedAt: digestRow.generatedAt,
          promptTokens: digestRow.promptTokens,
          completionTokens: digestRow.completionTokens,
          cached: true,
          reposIncluded: repos.length,
          reposExcluded: 0,
        }
      : null;

    const cost = db
      .prepare(
        "SELECT count(*) calls, COALESCE(SUM(promptTokens),0) promptTokens, COALESCE(SUM(completionTokens),0) completionTokens FROM ai_outputs"
      )
      .get() as AICostSummary;

    const feedback = db
      .prepare(
        "SELECT field, aiValue, correctedValue, note, entityId, createdAt FROM feedback ORDER BY createdAt DESC LIMIT 200"
      )
      .all() as LearnedItem[];

    const stats: AtlasStats = {
      lastScanAt: getMeta(db, "lastScanAt"),
      repoCount: repos.length,
      todoCount: Number(getMeta(db, "todoCount") ?? todos.length),
      activityCount: Number(getMeta(db, "activityCount") ?? activity.length),
      publicCount: repos.filter((r) => r.visibility === "public").length,
      privateCount: repos.filter((r) => r.visibility === "private").length,
      forkCount: repos.filter((r) => r.isFork === 1).length,
      needsAttention: repos.filter((r) => r.signals.attention.length > 0).length,
      openP0: todos.filter((t) => t.priority === "P0" && t.status === "open").length,
    };

    const contextCards = (
      db
        .prepare("SELECT * FROM context_cards WHERE status = 'active'")
        .all() as CardRow[]
    ).map(rowToCard);
    const contextMetrics = getMetrics(db);
    const sessions = getSessions(db);

    // Session board, as the last scan derived it. A parse failure surfaces as
    // null here AND as an error section in the freshness block below — absent
    // data must never render as a quiet empty board.
    let sessionBoard: SessionBoard | null = null;
    const boardRaw = getMeta(db, "sessionBoard");
    if (boardRaw) {
      try {
        sessionBoard = JSON.parse(boardRaw) as SessionBoard;
      } catch {
        sessionBoard = null;
      }
    }

    // Feature usage: OWNER rollup. Full detail — real project names, full-
    // precision timestamps, and the last 80 raw events (with cwd/branch) for the
    // drill-down timeline. Gitignored owner snapshot only; never committed.
    const usage = rollupEvents(getToolEvents(db), {
      public: false,
      now: new Date(),
      recentLimit: 80,
    });
    const tokens = rollupTokens(getUsageRequests(db), getUsageCarry(db), {
      now: new Date(),
      headroomNote: HEADROOM_NOTE,
    });

    const builtAt = new Date().toISOString();
    // Roadmap and strategy markdown live on the owner machine; read them here
    // so the deployed host (which has no filesystem) can still render them.
    const roadmap = loadRoadmap();
    const strategy = loadStrategyDocs();

    return {
      generatedAt: builtAt,
      stats,
      repos,
      activity,
      summaries,
      summaryDates,
      todos,
      decisions,
      decisionSkips,
      digest,
      cost,
      feedback,
      ai,
      contextCards,
      contextMetrics,
      sessions,
      sessionBoard,
      usage,
      tokens,
      roadmap,
      strategy,
      freshness: {
        ...computeFreshness(db, builtAt, { owner: true }),
        // Read straight off disk in the line above, so the build instant IS the
        // collection instant. Not a file mtime — that records a checkout.
        roadmap: liveSection(builtAt, roadmap.length),
        strategy: liveSection(builtAt, strategy.length),
      },
    };
  } finally {
    db.close();
  }
}

let ownerSnapshotCache: OwnerSnapshot | null = null;

/** Load the deployed owner snapshot (used when ATLAS_MODE=owner). */
export function loadOwnerSnapshot(): OwnerSnapshot {
  if (ownerSnapshotCache) return ownerSnapshotCache;
  if (!fs.existsSync(ownerSnapshotPath())) {
    throw new Error(
      "atlas: owner-snapshot.json not found. Run `npm run snapshot:owner` to generate it."
    );
  }
  ownerSnapshotCache = JSON.parse(
    fs.readFileSync(ownerSnapshotPath(), "utf8")
  ) as OwnerSnapshot;
  return ownerSnapshotCache;
}
