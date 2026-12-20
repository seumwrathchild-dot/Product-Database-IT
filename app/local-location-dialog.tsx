import { useState } from "react";
import {
  clearDefaultLocalLocation,
  copyPathToClipboardSync,
  saveDefaultLocalLocationSync,
  type LocalLocationTarget,
} from "@/lib/local-locations";

export function LocalLocationDialog({
  target,
  title,
  currentPath,
  onClose,
}: {
  target: LocalLocationTarget;
  title: string;
  currentPath: string;
  onClose: () => void;
}) {
  const [value, setValue] = useState(currentPath);
  const [copied, setCopied] = useState(false);

  const handleSave = () => {
    saveDefaultLocalLocationSync(target, value);
    onClose();
  };

  const handleClear = async () => {
    await clearDefaultLocalLocation(target);
    setValue("");
    onClose();
  };

  const handleCopy = () => {
    if (copyPathToClipboardSync(value)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="local-location-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h3 id="local-location-title">{title} — Remembered Local Folder</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog">
            ×
          </button>
        </div>
        <p className="muted">
          Save a folder label or path note so you can quickly reopen or paste the same folder on
          this device. On supported browsers, picking a folder also remembers direct read access.
        </p>
        <label className="field-stack">
          <span>Folder path or label</span>
          <input
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="e.g. D:\\IT-Reports\\Sales"
          />
        </label>
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={handleCopy} disabled={!value.trim()}>
            {copied ? "Copied" : "Copy path"}
          </button>
          <button
            type="button"
            className="secondary danger-text"
            onClick={() => void handleClear()}
            disabled={!currentPath}
          >
            Clear saved folder
          </button>
          <div className="spacer" />
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" onClick={handleSave}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
