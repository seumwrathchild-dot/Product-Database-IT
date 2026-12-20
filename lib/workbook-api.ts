import { env } from "cloudflare:workers";
import { workbookBodyLimit, workbookTypes, type WorkbookKind } from "./fields";

export function workbookApi(kind: WorkbookKind) {
  const { name, fields, search, batchSize } = workbookTypes[kind];
  const imports = `"${name} Imports"`;
  const table = `"${name} Table"`;
  const keys = fields.map(([key]) => key);
  const productColumn = keys.indexOf("product") + 1;
  const values = keys.map((_, index) => `json_extract(value, '$[${index + 1}]')`);
  const savedImports = `SELECT id FROM ${imports} WHERE owner_id = ?1 AND saved_at IS NOT NULL`;
  const sameRow = keys.map((key) => `saved.${key} IS incoming.${key}`).join(" AND ");

  function json(body: unknown, status = 200) {
    return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  }

  async function GET(request: Request) {
    const owner = request.headers.get("oai-authenticated-user-id");
    if (!owner) return json({ error: `Sign in to view your ${kind} records.` }, 401);
    const db = env.DB;
    if (!db) return json({ error: "The database is unavailable." }, 503);
    const params = new URL(request.url).searchParams;
    const before = Number(params.get("before"));
    const term = (params.get("q") ?? "").trim().slice(0, 120);
    const conditions = [`import_id IN (${savedImports})`];
    const bindings: (string | number)[] = [owner];
    if (Number.isSafeInteger(before) && before > 0) {
      conditions.push("id < ?");
      bindings.push(before);
    }
    if (term) {
      const pattern = "%" + term.replace(/[\\%_]/g, "\\$&") + "%";
      conditions.push("(" + search.map((key) => `${key} LIKE ? ESCAPE '\\'`).join(" OR ") + ")");
      bindings.push(...search.map(() => pattern));
    }
    try {
      const [saved, page] = await db.batch<Record<string, unknown>>([
        db.prepare(`SELECT sum(row_count) AS rows, max(saved_at) AS savedAt FROM ${imports}
          WHERE owner_id = ?1 AND saved_at IS NOT NULL HAVING count(*) > 0`).bind(owner),
        db.prepare(`SELECT id, source_path, source_row, ${keys.join(", ")} FROM ${table}
          WHERE ${conditions.join(" AND ")} ORDER BY id DESC LIMIT 51`).bind(...bindings),
      ]);
      return json({ rows: page.results.slice(0, 50), next: page.results.length > 50 ? page.results[49].id : null,
        saved: saved.results[0] ?? null });
    } catch {
      return json({ error: `The ${name} Table could not be loaded. Try again.` }, 503);
    }
  }

  async function readPayload(request: Request): Promise<Record<string, unknown> | null> {
    const reader = request.body?.getReader();
    if (!reader) return null;
    const decoder = new TextDecoder();
    let input = "";
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > workbookBodyLimit) {
          await reader.cancel();
          return null;
        }
        input += decoder.decode(value, { stream: true });
      }
      const payload: unknown = JSON.parse(input + decoder.decode());
      return payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }

  function positiveInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  }

  function validRow(row: unknown) {
    if (!Array.isArray(row) || row.length !== keys.length + 1) return false;
    const product = row[productColumn];
    if (kind === "sales" && typeof product === "string" && product.trim().toUpperCase() === "N/A") return false;
    return (
      positiveInteger(row[0]) && row[0] >= 2 && row[0] <= 1_048_576 &&
      row.slice(1).every((value) => value === null || (typeof value === "string" && value.length <= 32767)) &&
      row.slice(1).some((value) => value !== null && value !== "")
    );
  }

  async function POST(request: Request) {
    const owner = request.headers.get("oai-authenticated-user-id");
    if (!owner) return json({ error: `Sign in to import ${kind} records.` }, 401);
    const db = env.DB;
    if (!db) return json({ error: "The database is unavailable." }, 503);
    if (request.headers.get("Sec-Fetch-Site") === "cross-site" ||
        request.headers.get("Origin") !== new URL(request.url).origin) {
      return json({ error: "Open Product Database (IT) directly to import records." }, 403);
    }
    if (request.headers.get("Content-Type")?.split(";")[0] !== "application/json") {
      return json({ error: "Expected a JSON import request." }, 415);
    }
    const payload = await readPayload(request);
    if (!payload) return json({ error: "The import request was invalid or too large." }, 400);
    const { action, importId } = payload;
    try {
      if (action === "start") {
        const run = await db.prepare(`INSERT INTO ${imports} (owner_id) VALUES (?) RETURNING id`)
          .bind(owner).first<{ id: number }>();
        if (!run) return json({ error: "Could not start the import. Try again." }, 503);
        return json({ importId: run.id });
      }
      if (!positiveInteger(importId)) return json({ error: "Missing import." }, 400);
      if (action === "rows") {
        const { hash, path, rows } = payload;
        if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash) ||
            typeof path !== "string" || !path || path.endsWith("/") || path.length > 1500 ||
            !Array.isArray(rows) || !rows.length || rows.length > batchSize || !rows.every(validRow)) {
          return json({ error: "Invalid workbook or row." }, 400);
        }
        const run = await db.prepare(`SELECT id FROM ${imports}
          WHERE owner_id = ? AND id = ? AND saved_at IS NULL`).bind(owner, importId).first();
        if (!run) return json({ error: "This import is no longer open." }, 409);
        await db.prepare(`INSERT INTO ${table} (import_id, source_hash, source_path, source_row, ${keys.join(", ")})
          SELECT runs.id, ?3, ?4, json_extract(value, '$[0]'), ${values.join(", ")}
          FROM json_each(?5) JOIN ${imports} runs ON runs.id = ?2
          WHERE runs.owner_id = ?1 AND runs.saved_at IS NULL
          ON CONFLICT (import_id, source_hash, source_path, source_row) DO NOTHING`)
          .bind(owner, importId, hash, path, JSON.stringify(rows)).run();
        return json({ ok: true });
      }
      if (action === "finish") {
        const { files, rows } = payload;
        if (!positiveInteger(files) || !positiveInteger(rows)) return json({ error: "There are no rows to save." }, 400);
        // Validate, compare, and publish in one transaction so retries and concurrent imports
        // cannot publish incomplete data or both add the same rows from a repeated workbook.
        const openImport = `owner_id = ?1 AND id = ?2 AND saved_at IS NULL`;
        const [, , finished] = await db.batch<{ added: number }>([
          db.prepare(`UPDATE ${imports} SET file_count = ?3
            WHERE ${openImport} AND file_count IS NULL
              AND (SELECT count(*) FROM ${table} WHERE import_id = ?2) = ?4
              AND (SELECT count(*) FROM (SELECT DISTINCT source_hash, source_path FROM ${table} WHERE import_id = ?2)) = ?3`)
            .bind(owner, importId, files, rows),
          db.prepare(`DELETE FROM ${table} AS incoming
            WHERE incoming.import_id = ?2
              AND EXISTS (SELECT 1 FROM ${imports} WHERE ${openImport} AND file_count IS NOT NULL)
              AND EXISTS (
                SELECT 1 FROM ${table} saved JOIN ${imports} runs ON runs.id = saved.import_id
                WHERE runs.owner_id = ?1 AND saved.source_name = incoming.source_name AND ${sameRow}
                  AND (runs.saved_at IS NOT NULL OR (
                    saved.import_id = ?2 AND saved.id < incoming.id
                    AND (saved.source_hash <> incoming.source_hash OR saved.source_path <> incoming.source_path)
                  ))
              )`).bind(owner, importId),
          db.prepare(`UPDATE ${imports} SET saved_at = ?3,
            row_count = (SELECT count(*) FROM ${table} WHERE import_id = ?2)
            WHERE ${openImport} AND file_count IS NOT NULL
            RETURNING row_count AS added`).bind(owner, importId, new Date().toISOString()),
        ]);
        const saved = finished.results[0];
        if (!saved) return json({ error: "This import is incomplete or already saved." }, 409);
        return json({ added: saved.added, skipped: rows - saved.added, files });
      }
      return json({ error: "Invalid import action." }, 400);
    } catch {
      return json({ error: "Could not save the import. Try again." }, 503);
    }
  }
  return { GET, POST };
}
