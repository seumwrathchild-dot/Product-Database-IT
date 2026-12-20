import { workbookTypes, type ImportKind } from "./fields";
import type { SourceRowTuple } from "./local-workbook-store";
import type { ReleaseDateImportRow } from "./release-dates";

export type ParsedWorkbookResult = {
  hash: string;
  rows: SourceRowTuple[];
  excluded: number;
  sheet: string;
};

export function parseWorkbookFile(
  file: File,
  kind: ImportKind,
): Promise<ParsedWorkbookResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker("/read-workbook.js");
    worker.onmessage = ({
      data,
    }: MessageEvent<{
      hash?: string;
      rows?: SourceRowTuple[];
      excluded?: number;
      sheet?: string;
      error?: string;
    }>) => {
      worker.terminate();
      if (data.error || !data.hash || !data.rows) {
        reject(new Error(data.error || "Could not read this Excel file."));
        return;
      }
      resolve({
        hash: data.hash,
        rows: data.rows,
        excluded: data.excluded ?? 0,
        sheet: data.sheet ?? "Sheet1",
      });
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || "Workbook parser worker failed."));
    };
    worker.postMessage({
      file,
      fields: workbookTypes[kind].fields,
      kind,
    });
  });
}

export function parseReleaseDatesFile(file: File): Promise<ReleaseDateImportRow[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker("/read-workbook.js");
    worker.onmessage = ({
      data,
    }: MessageEvent<{
      rows?: ReleaseDateImportRow[];
      error?: string;
    }>) => {
      worker.terminate();
      if (data.error || !data.rows) {
        reject(new Error(data.error || "Could not read release dates workbook."));
        return;
      }
      resolve(data.rows);
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || "Release date parser worker failed."));
    };
    worker.postMessage({
      file,
      fields: [],
      kind: "releaseDates",
    });
  });
}
