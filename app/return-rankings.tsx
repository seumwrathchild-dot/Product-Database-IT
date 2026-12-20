import { useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { LocalDataset } from "@/lib/local-workbook-store";
import type { RecordFilters } from "@/lib/record-filters";
import {
  downloadTablePng,
  rankingDownloadTable,
  rankingTitles,
  reportPercentages,
  reportQuantities,
} from "@/lib/report-downloads";
import {
  rankingFilter,
  type RankingKind,
  type ReturnFilters,
} from "@/lib/report-return-filters";
import {
  buildRankingChoices,
  type ReturnRanking,
  type ReturnRankingsReport,
} from "@/lib/return-rankings";
import { ReportDownloadButton } from "./report-download-button";

function RankingPicker({
  model,
  kind,
  dataset,
  workspaceFilters,
  filters,
  fallbackChoices,
  onSelect,
  onClose,
}: {
  model: string;
  kind: RankingKind;
  dataset: LocalDataset | null;
  workspaceFilters: RecordFilters;
  filters: ReturnFilters;
  fallbackChoices: ReturnRanking[];
  onSelect: (value: string) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();

  const choices = useMemo(() => {
    if (dataset) {
      return buildRankingChoices(dataset, workspaceFilters, model, filters, kind, search);
    }
    return query
      ? fallbackChoices.filter((c) => c.label.toLowerCase().includes(query))
      : fallbackChoices;
  }, [dataset, workspaceFilters, model, filters, kind, search, fallbackChoices, query]);

  const label = kind === "problems" ? "Search problem categories" : "Search spare parts";

  return (
    <div
      id={`report-pick-${kind}`}
      className="report-ranking-picker"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <input
        type="search"
        placeholder={label}
        aria-label={label}
        value={search}
        autoFocus
        onChange={(event) => setSearch(event.target.value)}
      />
      {!choices.length ? (
        <p className="muted small-note picker-empty" role="status">
          No matching choices.
        </p>
      ) : (
        <ul>
          {choices.map(({ label: choiceLabel, count }) => (
            <li key={choiceLabel}>
              <button
                type="button"
                className="picker-choice-btn"
                aria-pressed={filters[rankingFilter[kind]] === choiceLabel}
                onClick={() => onSelect(choiceLabel)}
              >
                <span className="choice-name">{choiceLabel}</span>
                <span className="choice-count">{reportQuantities.format(count)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ReturnRankingPanel({
  kind,
  model,
  dataset,
  workspaceFilters,
  report,
  filters,
  pickerOpen,
  onTogglePicker,
  onSelect,
}: {
  kind: RankingKind;
  model: string;
  dataset: LocalDataset | null;
  workspaceFilters: RecordFilters;
  report: ReturnRankingsReport | null;
  filters: ReturnFilters;
  pickerOpen: boolean;
  onTogglePicker: () => void;
  onSelect: (value: string) => void;
}) {
  const title = rankingTitles[kind];
  const trigger = useRef<HTMLButtonElement>(null);

  function select(label: string) {
    onSelect(label);
    trigger.current?.focus({ preventScroll: true });
  }

  return (
    <section className="handset-age-table return-ranking" aria-label={title}>
      <div className="return-ranking-heading">
        <h4>
          <button
            ref={trigger}
            type="button"
            className="return-ranking-trigger"
            aria-expanded={pickerOpen}
            aria-controls={pickerOpen ? `report-pick-${kind}` : undefined}
            onClick={onTogglePicker}
          >
            <span>{title}</span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
        </h4>
        <ReportDownloadButton
          format="png"
          label={`Download ${title} PNG`}
          disabled={!report?.[kind].length}
          onDownload={async () => {
            if (report) {
              await downloadTablePng(model, filters, rankingDownloadTable(report, kind));
            }
          }}
        />
      </div>

      {pickerOpen ? (
        <RankingPicker
          model={model}
          kind={kind}
          dataset={dataset}
          workspaceFilters={workspaceFilters}
          filters={filters}
          fallbackChoices={report?.[kind] ?? []}
          onSelect={select}
          onClose={() => {
            onTogglePicker();
            trigger.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}

      {!report ? (
        <p className="return-ranking-status muted" role="status">
          Unavailable
        </p>
      ) : !report[kind].length ? (
        <p className="return-ranking-status muted">No entries for {model}.</p>
      ) : (
        <div
          className="table-wrap return-ranking-scroll"
          tabIndex={0}
          role="region"
          aria-label={`${title} for ${model}`}
        >
          <table aria-label={title}>
            <thead>
              <tr>
                <th scope="col">{kind === "problems" ? "Category" : "Spare part"}</th>
                <th scope="col" className="num" title="Service-ticket count">
                  SRs
                </th>
                <th scope="col" className="num" title="Percentage of model sales">
                  Sales %
                </th>
                <th scope="col" className="num" title="Percentage of service-ticket rows">
                  SR %
                </th>
              </tr>
            </thead>
            <tbody>
              {report[kind].map(({ label, count }) => {
                const active = filters[rankingFilter[kind]] === label;
                return (
                  <tr key={label} className={active ? "selected-row" : undefined}>
                    <th scope="row">
                      <button
                        type="button"
                        className={`return-ranking-choice ${active ? "is-selected" : ""}`}
                        aria-pressed={active}
                        onClick={() => select(label)}
                      >
                        {label}
                      </button>
                    </th>
                    <td className="num">{reportQuantities.format(count)}</td>
                    <td className="num">
                      {report.salesTotal > 0
                        ? reportPercentages.format(count / report.salesTotal)
                        : "—"}
                    </td>
                    <td className="num">
                      {report.srTotal > 0 ? reportPercentages.format(count / report.srTotal) : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
