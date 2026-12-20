import { useState } from "react";
import { Download, FileSpreadsheet, Image as ImageIcon } from "lucide-react";

export function ReportDownloadButton({
  format,
  label,
  disabled,
  onDownload,
}: {
  format: "png" | "excel";
  label: string;
  disabled?: boolean;
  onDownload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClick = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDownload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="download-action">
      <button
        type="button"
        className={`secondary compact-btn ${format === "png" ? "png-btn" : "excel-btn"}`}
        disabled={disabled || busy}
        title={label}
        aria-label={label}
        onClick={() => void handleClick()}
      >
        {format === "png" ? (
          <ImageIcon size={14} aria-hidden="true" />
        ) : (
          <FileSpreadsheet size={15} aria-hidden="true" />
        )}
        <span>
          {busy
            ? format === "png"
              ? "Saving PNG..."
              : "Exporting..."
            : format === "png"
              ? "PNG"
              : label}
        </span>
        {format === "excel" && !busy ? <Download size={13} aria-hidden="true" /> : null}
      </button>
      {error ? <span className="inline-error">{error}</span> : null}
    </span>
  );
}
