import { useState } from "react";
import {
  emptyFilters,
  filterInputLimit,
  hasActiveFilters,
  normalizeFilter,
  type FilterOptions,
  type RecordFilters,
} from "@/lib/record-filters";
import { saveWorkflowToFirestore } from "@/lib/firestore-store";
import { formatFirestoreErrorMessage } from "@/lib/firestore-errors";
import { useFirebaseAuth } from "./firebase-provider";
import { StepUpdated } from "./step-updated";

function FacetInput({
  id,
  label,
  placeholder,
  options,
  selected,
  onAdd,
  onRemove,
}: {
  id: string;
  label: string;
  placeholder: string;
  options: string[];
  selected: string[];
  onAdd: (value: string) => void;
  onRemove: (value: string) => void;
}) {
  const [draft, setDraft] = useState("");

  const commit = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onAdd(trimmed);
    setDraft("");
  };

  return (
    <div className="filter-facet">
      <label htmlFor={id} className="facet-label">
        {label}
      </label>
      <div className="facet-input-row">
        <input
          id={id}
          list={`${id}-options`}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
          placeholder={placeholder}
        />
        <datalist id={`${id}-options`}>
          {options.slice(0, 400).map((opt) => (
            <option key={opt} value={opt} />
          ))}
        </datalist>
        <button
          type="button"
          className="secondary"
          onClick={commit}
          disabled={!draft.trim() || selected.length >= filterInputLimit}
        >
          Add
        </button>
      </div>
      {selected.length ? (
        <div className="facet-list">
          {selected.map((item) => (
            <span key={item} className="filter-chip">
              <span>{item}</span>
              <button
                type="button"
                aria-label={`Remove ${item}`}
                onClick={() => onRemove(item)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : (
        <p className="muted small-note">All {label.toLowerCase()} included</p>
      )}
    </div>
  );
}

export function FilterRecords({
  savedFilters,
  updatedAt,
  options,
  onSaved,
}: {
  savedFilters: RecordFilters;
  updatedAt: string | null;
  options: FilterOptions;
  onSaved: (next: RecordFilters, updatedAt: string | null) => void;
}) {
  const { user } = useFirebaseAuth();
  const [draft, setDraft] = useState<RecordFilters>(savedFilters);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const addItem = (facet: keyof RecordFilters, value: string) => {
    setDraft((prev) =>
      normalizeFilter({
        ...prev,
        [facet]: [...prev[facet], value],
      }),
    );
  };

  const removeItem = (facet: keyof RecordFilters, value: string) => {
    setDraft((prev) => ({
      ...prev,
      [facet]: prev[facet].filter((item) => item.toLowerCase() !== value.toLowerCase()),
    }));
  };

  const handleApply = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const now = new Date().toISOString();
      const saved = await saveWorkflowToFirestore(user.uid, draft, { filter: now });
      onSaved(saved.filters, saved.updates.filter);
      setStatus({
        kind: "ok",
        text: hasActiveFilters(saved.filters)
          ? "Filters saved and applied across tables, merge, slots, and reports."
          : "Filters cleared. All IT products, models, and distributors are included.",
      });
    } catch (error) {
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not save workflow filters."),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    const empty = emptyFilters();
    setDraft(empty);
    setSaving(true);
    setStatus(null);
    try {
      const now = new Date().toISOString();
      const saved = await saveWorkflowToFirestore(user.uid, empty, { filter: now });
      onSaved(saved.filters, saved.updates.filter);
      setStatus({ kind: "ok", text: "Cleared all active filters." });
    } catch (error) {
      setStatus({
        kind: "error",
        text: formatFirestoreErrorMessage(error, "Could not clear filters."),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Filter Records</h2>
          <p className="muted">
            Scope tables, Sales-to-Repair merging, slot calculation, and reports by Product
            category, Model, and Distributor.
          </p>
        </div>
        <StepUpdated label="Filters updated" timestamp={updatedAt} />
      </div>

      <div className="filter-grid">
        <FacetInput
          id="filter-products"
          label="Products"
          placeholder="e.g. Laptop, Monitor, Printer"
          options={options.products}
          selected={draft.products}
          onAdd={(v) => addItem("products", v)}
          onRemove={(v) => removeItem("products", v)}
        />
        <FacetInput
          id="filter-models"
          label="Models"
          placeholder="e.g. Tamarind EX38"
          options={options.models}
          selected={draft.models}
          onAdd={(v) => addItem("models", v)}
          onRemove={(v) => removeItem("models", v)}
        />
        <FacetInput
          id="filter-distributors"
          label="Distributors"
          placeholder="Distributor name or code"
          options={options.distributors}
          selected={draft.distributors}
          onAdd={(v) => addItem("distributors", v)}
          onRemove={(v) => removeItem("distributors", v)}
        />
      </div>

      <div className="panel-actions">
        <button type="button" onClick={() => void handleApply()} disabled={saving}>
          {saving ? "Saving..." : "Apply Filters"}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => void handleClear()}
          disabled={saving || (!hasActiveFilters(draft) && !hasActiveFilters(savedFilters))}
        >
          Clear Filters
        </button>
      </div>

      {status ? (
        <p className={`status ${status.kind === "error" ? "error" : "ok"}`}>{status.text}</p>
      ) : null}
    </section>
  );
}
