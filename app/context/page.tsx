import type { Metadata } from "next";
import { getArtifactBuiltAt, getContextCards, getContextMetrics, getFreshness } from "@/lib/public-artefact";
import { PageHeader } from "@/components/PageHeader";
import { ContextMetrics } from "@/components/ContextMetrics";
import { ContextView } from "@/components/ContextView";
import { EmptyState } from "@/components/EmptyState";

export const dynamic = "force-dynamic";
const SUBTITLE =
  "Verified facts about your projects, each pinned to its sources and a re-check command, so stale context flags itself instead of misleading you.";
export const metadata: Metadata = { title: "Context", description: SUBTITLE };

export default async function ContextPage() {
  let cards;
  let metrics;
  try {
    cards = getContextCards();
    metrics = getContextMetrics();
  } catch {
    return (
      <div className="px-5 py-8 pb-20 md:px-8">
        <EmptyState />
      </div>
    );
  }

  return (
    <div className="px-5 py-8 pb-20 md:px-8">
      <PageHeader
        title="Context"
        subtitle={SUBTITLE}
        freshness={getFreshness("context")}
        artifactBuiltAt={getArtifactBuiltAt()}
      />
      <ContextMetrics m={metrics} publicView={true} />
      <ContextView cards={cards} />
    </div>
  );
}
