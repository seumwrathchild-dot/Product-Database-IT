import { useRef, useState } from "react";
import {
  calculateSalesSlotsLocally,
  mergeRepairsOntoSales,
} from "@/lib/local-workbook-store";
import { saveWorkflowToFirestore } from "@/lib/firestore-store";
import { formatFirestoreErrorMessage } from "@/lib/firestore-errors";
import type { RecordFilters, WorkflowUpdates } from "@/lib/record-filters";
import { normalizeModelLookup, type ReleaseDateRow } from "@/lib/release-dates";
import { useFirebaseAuth } from "./firebase-provider";
import { StepUpdated } from "./step-updated";

export function SlotsWorkflow({
  filters,
  updates,
  salesCount,
  repairCount,
  releaseDates,
  useFirstSalesDateAsReleaseDate,
  onWorkflowUpdated,
}: {
  filters: RecordFilters;
  updates: WorkflowUpdates;
  salesCount: number;
  repairCount: number;
  releaseDates: ReleaseDateRow[];
  useFirstSalesDateAsReleaseDate: boolean;
  onWorkflowUpdated: (nextUpdates: WorkflowUpdates) => void;
}) {
  const { user } = useFirebaseAuth();
  const [activeTask, setActiveTask] = useState<"merge" | "slots" | null>(null);
  const [progress, setProgress] = useState<{ processed: number; total: number; hit: number } | null>(
    null,
  );
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const runMerge = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setActiveTask("merge");
    setStatus(null);
    setProgress({ processed: 0, total: salesCount, hit: 0 });
    try {
      const result = await mergeRepairsOntoSales(
        user.uid,
        filters,
        (processed, total, matched) => {
          setProgress({ processed, total, hit: matched });
        },
        controller.signal,
      );
      const now = new Date().toISOString();
      const saved = await saveWorkflowToFirestore(user.uid, filters, { merge: now });
      onWorkflowUpdated(saved.updates);
      setStatus({
        kind: "ok",
        text: controller.signal.aborted
          ? `Merge stopped after ${result.processed.toLocaleString()} sales rows (${result.matched.toLocaleString()} matched).`
          : `Matched ${result.matched.toLocaleString()} repairs onto ${result.processed.toLocaleString()} filtered Sales rows (SL No ↔ Barcode using Sale Date).`,
      });
    } catch (error) {
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not merge repairs onto sales."),
      });
    } finally {
      abortRef.current = null;
      setActiveTask(null);
    }
  };

  const runSlots = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setActiveTask("slots");
    setStatus(null);
    setProgress({ processed: 0, total: salesCount, hit: 0 });
    try {
      const releaseMap = new Map<string, string | null>();
      for (const rd of releaseDates) {
        releaseMap.set(normalizeModelLookup(rd.model), rd.releaseDate);
      }
      const result = await calculateSalesSlotsLocally(
        user.uid,
        filters,
        releaseMap,
        (processed, total, calculated) => {
          setProgress({ processed, total, hit: calculated });
        },
        controller.signal,
        { useFirstSalesDateAsReleaseDate },
      );
      const now = new Date().toISOString();
      const saved = await saveWorkflowToFirestore(user.uid, filters, { slots: now });
      onWorkflowUpdated(saved.updates);
      setStatus({
        kind: "ok",
        text: controller.signal.aborted
          ? `Slot calculation stopped after ${result.processed.toLocaleString()} rows.`
          : `Calculated Sales Slot, Repair Slot, and Age Slot for ${result.calculated.toLocaleString()} of ${result.processed.toLocaleString()} filtered Sales rows.`,
      });
    } catch (error) {
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not calculate slots."),
      });
    } finally {
      abortRef.current = null;
      setActiveTask(null);
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Merge Repairs &amp; Calculate Slots</h2>
          <p className="muted">
            Step 1 matches IT Sales <strong>SL No</strong> to Repair <strong>Barcode</strong>{" "}
            anchored on <strong>Sale Date</strong>. Step 2 computes <strong>Sales Slot</strong>,{" "}
            <strong>Repair Slot</strong>, and <strong>Age Slot</strong> against imported Model
            Release Dates.
          </p>
        </div>
        <div className="step-stack">
          <StepUpdated label="Last merged" timestamp={updates.merge} />
          <StepUpdated label="Slots calculated" timestamp={updates.slots} />
        </div>
      </div>

      <div className="panel-actions">
        <button
          type="button"
          onClick={() => void runMerge()}
          disabled={activeTask !== null || salesCount === 0 || repairCount === 0}
        >
          {activeTask === "merge" ? "Merging..." : "1. Merge Repairs onto Sales"}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => void runSlots()}
          disabled={activeTask !== null || salesCount === 0}
        >
          {activeTask === "slots" ? "Calculating..." : "2. Calculate Sales / Repair / Age Slots"}
        </button>
        {activeTask ? (
          <button
            type="button"
            className="secondary"
            onClick={() => abortRef.current?.abort()}
          >
            Stop
          </button>
        ) : null}
      </div>

      {useFirstSalesDateAsReleaseDate ? (
        <p className="muted small-note">
          Using each model&apos;s earliest <strong>Sale Date</strong> as its Release Date (configured
          in Quick Loading).
        </p>
      ) : releaseDates.length === 0 ? (
        <p className="muted small-note">
          Import Model Release Dates first (or enable &ldquo;Use first sales date as released
          date&rdquo; in Quick Loading) to populate Sales Slot and Repair Slot.
        </p>
      ) : null}

      {progress && progress.total > 0 ? (
        <div className="progress-block">
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{
                width: `${Math.min(100, Math.round((progress.processed / progress.total) * 100))}%`,
              }}
            />
          </div>
          <span className="muted small-note">
            {progress.processed.toLocaleString()} / {progress.total.toLocaleString()} processed ·{" "}
            {progress.hit.toLocaleString()} {activeTask === "merge" ? "matched" : "with slots"}
          </span>
        </div>
      ) : null}

      {status ? (
        <p className={`status ${status.kind === "error" ? "error" : "ok"}`}>{status.text}</p>
      ) : null}
    </section>
  );
}
