import { useRef, useState } from "react";
import { parseReleaseDatesFile } from "@/lib/parse-workbook-client";
import {
  clearReleaseDatesInFirestore,
  saveDriveLinkToFirestore,
  saveReleaseDatesToFirestore,
} from "@/lib/firestore-store";
import { formatFirestoreErrorMessage } from "@/lib/firestore-errors";
import {
  downloadDriveWorkbook,
  DriveAuthError,
  resolveDriveWorkbookSource,
} from "@/lib/google-drive";
import { completedMonths, reportDate } from "@/lib/model-report";
import type { ReleaseDateRow } from "@/lib/release-dates";
import { useFirebaseAuth } from "./firebase-provider";
import { StepUpdated } from "./step-updated";

export function ReleaseDatesManager({
  rows,
  updatedAt,
  driveUrl,
  onDriveUrlSaved,
  onUpdated,
}: {
  rows: ReleaseDateRow[];
  updatedAt: string | null;
  driveUrl: string | null;
  onDriveUrlSaved: (url: string | null) => void;
  onUpdated: (rows: ReleaseDateRow[], updatedAt: string | null) => void;
}) {
  const { user, driveAccessToken, connectGoogleDrive, clearDriveToken } = useFirebaseAuth();
  const [driveInput, setDriveInput] = useState(driveUrl ?? "");
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const today = reportDate();

  const importFile = async (file: File) => {
    setBusy(true);
    setStatus(null);
    try {
      const parsed = await parseReleaseDatesFile(file);
      const saved = await saveReleaseDatesToFirestore(user.uid, parsed);
      onUpdated(saved.rows, saved.updatedAt);
      setStatus({
        kind: "ok",
        text: `Imported ${saved.rows.length.toLocaleString()} model release dates from ${file.name} and synced to Firestore.`,
      });
    } catch (error) {
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not import model release dates."),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDriveLink = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const savedUrl = await saveDriveLinkToFirestore(
        user.uid,
        "releaseDatesDriveUrl",
        driveInput,
      );
      setDriveInput(savedUrl ?? "");
      onDriveUrlSaved(savedUrl);
      setStatus({
        kind: "ok",
        text: savedUrl
          ? "Saved Release Dates Google Drive link."
          : "Cleared Release Dates Google Drive link.",
      });
    } catch (error) {
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not save Google Drive link."),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLoadFromDrive = async () => {
    const targetUrl = driveInput.trim() || driveUrl || "";
    if (!targetUrl) {
      setStatus({
        kind: "error",
        text: "Paste a Google Drive workbook or folder link for Model Release Dates first.",
      });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      let token = driveAccessToken;
      if (!token) token = await connectGoogleDrive();
      if (!token) {
        setStatus({ kind: "error", text: "Google Drive sign-in was cancelled." });
        return;
      }
      const { files } = await resolveDriveWorkbookSource(targetUrl, token);
      if (!files.length) {
        throw new Error("No Excel workbook or Google Sheet found at that Drive link.");
      }
      const file = await downloadDriveWorkbook(files[0].driveFile, token);
      const parsed = await parseReleaseDatesFile(file);
      const saved = await saveReleaseDatesToFirestore(user.uid, parsed);
      if (driveInput.trim() !== (driveUrl ?? "")) {
        const savedUrl = await saveDriveLinkToFirestore(
          user.uid,
          "releaseDatesDriveUrl",
          targetUrl,
        );
        onDriveUrlSaved(savedUrl);
      }
      onUpdated(saved.rows, saved.updatedAt);
      setStatus({
        kind: "ok",
        text: `Loaded ${saved.rows.length.toLocaleString()} model release dates from Google Drive (${files[0].driveFile.name}).`,
      });
    } catch (error) {
      if (error instanceof DriveAuthError) clearDriveToken();
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not load release dates from Google Drive."),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setBusy(true);
    setStatus(null);
    try {
      await clearReleaseDatesInFirestore(user.uid);
      onUpdated([], null);
      setStatus({ kind: "ok", text: "Cleared all saved model release dates." });
    } catch (error) {
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not clear release dates."),
      });
    } finally {
      setBusy(false);
    }
  };

  const term = search.trim().toLowerCase();
  const visibleRows = term
    ? rows.filter(
        (r) =>
          r.model.toLowerCase().includes(term) ||
          (r.product ?? "").toLowerCase().includes(term) ||
          (r.series ?? "").toLowerCase().includes(term),
      )
    : rows;

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Model Release Dates</h2>
          <p className="muted">
            Import an Excel or Google Sheet containing <strong>Model</strong> and{" "}
            <strong>Release Date</strong> columns (optional <strong>Product</strong> and{" "}
            <strong>Series</strong>) to calculate Sales Slot, Repair Slot, and model age in
            months.
          </p>
        </div>
        <StepUpdated label="Release dates synced" timestamp={updatedAt} />
      </div>

      <div className="drive-link-bar">
        <input
          type="url"
          value={driveInput}
          onChange={(e) => setDriveInput(e.target.value)}
          placeholder="Google Drive file, Sheet, or folder URL for Release Dates"
          aria-label="Release Dates Google Drive URL"
        />
        <button
          type="button"
          className="secondary"
          onClick={() => void handleSaveDriveLink()}
          disabled={busy}
        >
          Save Link
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => void handleLoadFromDrive()}
          disabled={busy}
        >
          Load from Drive
        </button>
      </div>

      <div className="panel-actions">
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,.xlsm,.xlsb,.xls"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void importFile(file);
          }}
        />
        <button type="button" onClick={() => fileRef.current?.click()} disabled={busy}>
          {busy ? "Importing..." : "Import Release Dates (.xlsx)"}
        </button>
        {rows.length > 0 ? (
          <button
            type="button"
            className="secondary danger-text"
            onClick={() => void handleClear()}
            disabled={busy}
          >
            Clear All ({rows.length.toLocaleString()})
          </button>
        ) : null}
      </div>

      {status ? (
        <p className={`status ${status.kind === "error" ? "error" : "ok"}`}>{status.text}</p>
      ) : null}

      {rows.length > 0 ? (
        <div className="release-list-block">
          <div className="table-toolbar">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter models, product category, or series..."
            />
            <span className="muted table-count">
              {visibleRows.length.toLocaleString()} of {rows.length.toLocaleString()} models
            </span>
          </div>
          <div className="table-wrap compact-table">
            <table>
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Product</th>
                  <th>Series</th>
                  <th>Release Date</th>
                  <th className="num">Age (Months)</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.slice(0, 200).map((row) => {
                  const age = completedMonths(row.releaseDate, today);
                  return (
                    <tr key={row.modelKey}>
                      <td>{row.model}</td>
                      <td>{row.product ?? "—"}</td>
                      <td>{row.series ?? "—"}</td>
                      <td>{row.releaseDate ?? "—"}</td>
                      <td className="num">{age !== null ? `${age}m` : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
