"use client";

import { Sparkles } from "lucide-react";
import { AiBadge } from "@/components/AiBadge";
import {
  summaryPresentation,
  type RepoSummaryRecord,
} from "@/lib/ai/summary-presentation";

export function RepoSummary({
  available,
  eligible,
  eligibleReason,
  initial: summary,
  lastCommitAt,
}: {
  available: boolean;
  eligible: boolean;
  eligibleReason?: string | null;
  initial: RepoSummaryRecord | null;
  lastCommitAt: string | null;
}) {
  if (!available || !eligible) {
    return (
      <section className="rounded-[var(--radius-card)] border border-line bg-surface-1 p-4">
        <div className="flex items-center gap-2 text-sm text-faint">
          <Sparkles className="h-4 w-4 text-purple/60" />
          {!available ? "AI is off." : eligibleReason}
        </div>
      </section>
    );
  }

  const view = summaryPresentation(summary, lastCommitAt);

  return (
    <section className="rounded-[var(--radius-card)] border border-purple/20 bg-surface-1 p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <AiBadge label={view.show ? view.badge : undefined} />
      </div>

      {view.show ? (
        <>
          <p className="text-sm leading-relaxed text-muted">{view.text}</p>
          {view.staleFlag && <p className="mt-2 text-xs text-faint">{view.staleFlag}</p>}
        </>
      ) : (
        <p className="text-sm text-faint">No summary yet.</p>
      )}
    </section>
  );
}
