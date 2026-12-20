import { useRef, useState } from "react";
import {
  appendReplacementsIntoRepairs,
  loadLocalDataset,
} from "@/lib/local-workbook-store";
import {
  syncWorkspaceMetaFromLocal,
  type DatabaseSpaceSummary,
} from "@/lib/firestore-store";
import { formatFirestoreErrorMessage } from "@/lib/firestore-errors";
import { useFirebaseAuth } from "./firebase-provider";
import { StepUpdated } from "./step-updated";

export function AppendReplacements({
  updatedAt,
  replacementCount,
  onComplete,
}: {
  updatedAt: string | null;
  replacementCount: number;
  onComplete: (updatedAt: string, space: DatabaseSpaceSummary) => void;
}) {
  const { user } = useFirebaseAuth();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ processed: number; total: number; appended: number } | null>(
    null,
  );
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const runAppend = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setStatus(null);
    setProgress({ processed: 0, total: replacementCount, appended: 0 });
    try {
      const result = await appendReplacementsIntoRepairs(
        user.uid,
        (processed, total, appended) => {
          setProgress({ processed, total, appended });
        },
        controller.signal,
      );
      const now = new Date().toISOString();
      const dataset = await loadLocalDataset(user.uid);
      const space = await syncWorkspaceMetaFromLocal(user.uid, dataset, { append: now });
      onComplete(now, space);
      setStatus({
        kind: "ok",
        text: controller.signal.aborted
          ? `Stopped after checking ${result.appended + result.skipped} replacements (${result.appended.toLocaleString()} appended).`
          : `Appended ${result.appended.toLocaleString()} replacement rows into Repairs (${result.skipped.toLocaleString()} already present).`,
      });
    } catch (error) {
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not append replacements into repairs."),
      });
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Append Replacements into Repairs</h2>
          <p className="muted">
            Copies IT replacement rows into the Repairs table when their SR No (or Barcode) is not
            already recorded in Repairs, so replacement units are counted in repair rates and merge
            matching.
          </p>
        </div>
        <StepUpdated label="Last appended" timestamp={updatedAt} />
      </div>

      <div className="panel-actions">
        <button
          type="button"
          onClick={() => void runAppend()}
          disabled={running || replacementCount === 0}
        >
          {running
            ? "Appending..."
            : `Append Replacements (${replacementCount.toLocaleString()} loaded)`}
        </button>
        {running ? (
          <button
            type="button"
            className="secondary"
            onClick={() => abortRef.current?.abort()}
          >
            Stop
          </button>
        ) : null}
      </div>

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
            {progress.processed.toLocaleString()} / {progress.total.toLocaleString()} checked ·{" "}
            {progress.appended.toLocaleString()} appended
          </span>
        </div>
      ) : null}

      {status ? (
        <p className={`status ${status.kind === "error" ? "error" : "ok"}`}>{status.text}</p>
      ) : null}
    </section>
  );
}
