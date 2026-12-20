import { useState } from "react";
import { FolderOpen } from "lucide-react";

export type SelectableFolderOption = {
  path: string;
  fileCount: number;
};

export function FolderPickerDialog({
  title,
  sourceLabel,
  description,
  folders,
  confirmLabel = "Queue selected folders",
  onConfirm,
  onClose,
}: {
  title: string;
  sourceLabel?: string;
  description?: string;
  folders: SelectableFolderOption[];
  confirmLabel?: string;
  onConfirm: (selectedPaths: string[]) => void;
  onClose: () => void;
}) {
  const [checked, setChecked] = useState<Set<string>>(
    () => new Set(folders.map((f) => f.path)),
  );

  const selectedFiles = folders.reduce(
    (sum, folder) => (checked.has(folder.path) ? sum + folder.fileCount : sum),
    0,
  );

  function toggleFolder(path: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function selectAll() {
    setChecked(new Set(folders.map((f) => f.path)));
  }

  function clearAll() {
    setChecked(new Set());
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (checked.size === 0) return;
    const ordered = folders
      .filter((f) => checked.has(f.path))
      .map((f) => f.path);
    onConfirm(ordered);
  }

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal-card folder-picker-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-picker-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <form onSubmit={handleSubmit} className="folder-picker-form">
          <div className="modal-head">
            <h3 id="folder-picker-dialog-title">{title}</h3>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="Close folder picker"
            >
              ×
            </button>
          </div>

          {sourceLabel ? (
            <div className="folder-source-bar">
              <FolderOpen size={15} aria-hidden="true" />
              <span>
                Root folder: <strong>{sourceLabel}</strong>
              </span>
            </div>
          ) : null}

          <div className="folder-picker-controls">
            <p className="muted small-note">
              {description || "Check the folders and subfolders you want to include."}
            </p>
            <div className="folder-picker-bulk">
              <button
                type="button"
                className="secondary compact-btn"
                onClick={selectAll}
                disabled={checked.size === folders.length}
              >
                Select all
              </button>
              <button
                type="button"
                className="secondary compact-btn"
                onClick={clearAll}
                disabled={checked.size === 0}
              >
                Clear
              </button>
            </div>
          </div>

          <ul className="folder-picker-list">
            {folders.map((folder) => {
              const isChecked = checked.has(folder.path);
              return (
                <li key={folder.path}>
                  <label className={`folder-picker-item ${isChecked ? "is-checked" : ""}`}>
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleFolder(folder.path)}
                    />
                    <span className="folder-picker-path">{folder.path}</span>
                    <span className="folder-picker-count">
                      {folder.fileCount.toLocaleString()}{" "}
                      {folder.fileCount === 1 ? "file" : "files"}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>

          <div className="modal-actions folder-picker-footer">
            <span className="muted small-note">
              {checked.size.toLocaleString()} {checked.size === 1 ? "folder" : "folders"} ·{" "}
              {selectedFiles.toLocaleString()} {selectedFiles === 1 ? "file" : "files"} selected
            </span>
            <div className="spacer" />
            <button type="button" className="secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" disabled={checked.size === 0}>
              {confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
