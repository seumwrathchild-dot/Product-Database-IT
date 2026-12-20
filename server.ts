import "dotenv/config";
import express, { type Request, type Response } from "express";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { workbookBodyLimit, workbookTypes, type WorkbookKind } from "./lib/fields.ts";

const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const UPSTREAM_TIMEOUT_MS = 20_000;

const ENDPOINT_KIND = new Map<string, WorkbookKind>([
  ["/api/repairs", "repair"],
  ["/api/sales", "sales"],
  ["/api/replacements", "replacement"],
]);

type BridgeConfig =
  | {
      configured: true;
      baseUrl: string;
      upstreamOrigin: string;
      upstreamHost: string;
      configError: null;
    }
  | {
      configured: false;
      baseUrl: null;
      upstreamOrigin: null;
      upstreamHost: null;
      configError: string | null;
    };

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower === "metadata" ||
    lower === "metadata.google.internal"
  ) {
    return true;
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split(".").map(Number);
    const [a, b] = parts;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }

  if (ipVersion === 6) {
    if (
      lower === "::" ||
      lower === "::1" ||
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      lower.startsWith("fe8") ||
      lower.startsWith("fe9") ||
      lower.startsWith("fea") ||
      lower.startsWith("feb")
    ) {
      return true;
    }
    const mappedV4 = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedV4) {
      return isBlockedHostname(mappedV4[1]);
    }
  }

  return false;
}

function resolveBridgeConfig(): BridgeConfig {
  const raw = process.env.PRODUCT_DB_API_BASE_URL?.trim();
  if (!raw) {
    return {
      configured: false,
      baseUrl: null,
      upstreamOrigin: null,
      upstreamHost: null,
      configError: null,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return {
      configured: false,
      baseUrl: null,
      upstreamOrigin: null,
      upstreamHost: null,
      configError: "PRODUCT_DB_API_BASE_URL is not a valid URL.",
    };
  }

  if (parsed.protocol !== "https:") {
    return {
      configured: false,
      baseUrl: null,
      upstreamOrigin: null,
      upstreamHost: null,
      configError: "PRODUCT_DB_API_BASE_URL must use https://.",
    };
  }

  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return {
      configured: false,
      baseUrl: null,
      upstreamOrigin: null,
      upstreamHost: null,
      configError:
        "PRODUCT_DB_API_BASE_URL must not contain credentials, query parameters, or fragments.",
    };
  }

  if (isBlockedHostname(parsed.hostname)) {
    return {
      configured: false,
      baseUrl: null,
      upstreamOrigin: null,
      upstreamHost: null,
      configError:
        "PRODUCT_DB_API_BASE_URL must point to a public HTTPS host.",
    };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return {
    configured: true,
    baseUrl: `${parsed.origin}${normalizedPath}`,
    upstreamOrigin: parsed.origin,
    upstreamHost: parsed.host,
    configError: null,
  };
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function validateImportPayload(
  kind: WorkbookKind,
  payload: Record<string, unknown>,
): string | null {
  const { fields, batchSize } = workbookTypes[kind];
  const keys = fields.map(([key]) => key);
  const productColumn = keys.indexOf("product") + 1;
  const { action, importId } = payload;

  if (action === "start") {
    return null;
  }

  if (!positiveInteger(importId)) {
    return "Missing import.";
  }

  if (action === "rows") {
    const { hash, path: sourcePath, rows } = payload;
    if (
      typeof hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(hash) ||
      typeof sourcePath !== "string" ||
      !sourcePath ||
      sourcePath.endsWith("/") ||
      sourcePath.length > 1500 ||
      !Array.isArray(rows) ||
      !rows.length ||
      rows.length > batchSize
    ) {
      return "Invalid workbook or row.";
    }

    const valid = rows.every((row: unknown) => {
      if (!Array.isArray(row) || row.length !== keys.length + 1) return false;
      const product = row[productColumn];
      if (
        kind === "sales" &&
        typeof product === "string" &&
        product.trim().toUpperCase() === "N/A"
      ) {
        return false;
      }
      return (
        positiveInteger(row[0]) &&
        row[0] >= 2 &&
        row[0] <= 1_048_576 &&
        row
          .slice(1)
          .every(
            (value) =>
              value === null ||
              (typeof value === "string" && value.length <= 32767),
          ) &&
        row.slice(1).some((value) => value !== null && value !== "")
      );
    });

    return valid ? null : "Invalid workbook or row.";
  }

  if (action === "finish") {
    const { files, rows } = payload;
    if (!positiveInteger(files) || !positiveInteger(rows)) {
      return "There are no rows to save.";
    }
    return null;
  }

  return "Invalid import action.";
}

function readBoundedBody(req: Request, maxBytes: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (result: string | null) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.byteLength;
      if (total > maxBytes) {
        req.pause();
        finish(null);
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      finish(Buffer.concat(chunks).toString("utf8"));
    });

    req.on("error", () => {
      finish(null);
    });
  });
}

function isAllowedSameOrigin(req: Request): boolean {
  if (req.get("sec-fetch-site") === "cross-site") {
    return false;
  }

  const origin = req.get("origin");
  if (!origin) return true;

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }

  const forwardedHost = req
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const host = req.get("host")?.trim().toLowerCase();
  return originHost === forwardedHost || originHost === host;
}

function buildUpstreamHeaders(
  config: Extract<BridgeConfig, { configured: true }>,
  isJsonPost: boolean,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };

  if (isJsonPost) {
    headers["Content-Type"] = "application/json";
    headers["Origin"] = config.upstreamOrigin;
  }

  const authToken = process.env.PRODUCT_DB_API_AUTH_TOKEN?.trim();
  if (authToken) {
    headers["Authorization"] = `Bearer ${authToken}`;
  }

  const cfClientId = process.env.PRODUCT_DB_API_CF_ACCESS_CLIENT_ID?.trim();
  const cfClientSecret =
    process.env.PRODUCT_DB_API_CF_ACCESS_CLIENT_SECRET?.trim();
  if (cfClientId && cfClientSecret) {
    headers["CF-Access-Client-Id"] = cfClientId;
    headers["CF-Access-Client-Secret"] = cfClientSecret;
  }

  const userId = process.env.PRODUCT_DB_API_USER_ID?.trim();
  if (userId) {
    headers["oai-authenticated-user-id"] = userId;
  }

  return headers;
}

function sendNoStoreJson(res: Response, status: number, body: unknown) {
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json(body);
}

function failClosedMessage(config: BridgeConfig): string {
  if (config.configError) {
    return `Backend bridge misconfigured: ${config.configError}`;
  }
  return "Backend not configured: Cloudflare D1 (DB) is unavailable in AI Studio Preview. Configure PRODUCT_DB_API_BASE_URL in server secrets to connect through the server-side API bridge.";
}

async function handleWorkbookApi(req: Request, res: Response) {
  const kind = ENDPOINT_KIND.get(req.path);
  if (!kind) {
    return sendNoStoreJson(res, 404, { error: "Not found." });
  }

  const config = resolveBridgeConfig();
  if (!config.configured) {
    return sendNoStoreJson(res, 503, {
      error: failClosedMessage(config),
      code: "BACKEND_NOT_CONFIGURED",
    });
  }

  if (req.method === "GET") {
    const upstreamUrl = new URL(`${config.baseUrl}${req.path}`);
    const rawQuery = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : "";
    const rawBefore = typeof req.query.before === "string" ? Number(req.query.before) : NaN;
    if (rawQuery) {
      upstreamUrl.searchParams.set("q", rawQuery);
    }
    if (Number.isSafeInteger(rawBefore) && rawBefore > 0) {
      upstreamUrl.searchParams.set("before", String(rawBefore));
    }

    try {
      const upstream = await fetch(upstreamUrl, {
        method: "GET",
        headers: buildUpstreamHeaders(config, false),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      const data = await upstream.json().catch(() => null);
      if (!data || typeof data !== "object") {
        return sendNoStoreJson(res, 502, {
          error: "The configured backend bridge returned an invalid response.",
        });
      }
      return sendNoStoreJson(res, upstream.status, data);
    } catch {
      return sendNoStoreJson(res, 502, {
        error: "Could not reach the configured backend API bridge.",
      });
    }
  }

  if (req.method === "POST") {
    if (!isAllowedSameOrigin(req)) {
      return sendNoStoreJson(res, 403, {
        error: "Open Product Database (IT) directly to import records.",
      });
    }

    const contentType = req.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (contentType !== "application/json") {
      return sendNoStoreJson(res, 415, {
        error: "Expected a JSON import request.",
      });
    }

    const rawBody = await readBoundedBody(req, workbookBodyLimit);
    if (!rawBody) {
      return sendNoStoreJson(res, 400, {
        error: "The import request was invalid or too large.",
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return sendNoStoreJson(res, 400, {
        error: "The import request was invalid or too large.",
      });
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return sendNoStoreJson(res, 400, {
        error: "The import request was invalid or too large.",
      });
    }

    const validationError = validateImportPayload(
      kind,
      parsed as Record<string, unknown>,
    );
    if (validationError) {
      return sendNoStoreJson(res, 400, { error: validationError });
    }

    try {
      const upstream = await fetch(`${config.baseUrl}${req.path}`, {
        method: "POST",
        headers: buildUpstreamHeaders(config, true),
        body: rawBody,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      const data = await upstream.json().catch(() => null);
      if (!data || typeof data !== "object") {
        return sendNoStoreJson(res, 502, {
          error: "The configured backend bridge returned an invalid response.",
        });
      }
      return sendNoStoreJson(res, upstream.status, data);
    } catch {
      return sendNoStoreJson(res, 502, {
        error: "Could not reach the configured backend API bridge.",
      });
    }
  }

  res.setHeader("Allow", "GET, POST");
  return sendNoStoreJson(res, 405, { error: "Method not allowed." });
}

async function startServer() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);

  app.get("/api/backend-status", (_req, res) => {
    const config = resolveBridgeConfig();
    return sendNoStoreJson(res, 200, {
      configured: config.configured,
      mode: config.configured ? "server_bridge" : "not_configured",
      d1BindingAvailable: false,
      upstreamHost: config.upstreamHost,
      configError: config.configError,
      endpoints: ["/api/repairs", "/api/sales", "/api/replacements"],
      requiredEnvVars: ["PRODUCT_DB_API_BASE_URL"],
      optionalEnvVars: [
        "PRODUCT_DB_API_AUTH_TOKEN",
        "PRODUCT_DB_API_CF_ACCESS_CLIENT_ID",
        "PRODUCT_DB_API_CF_ACCESS_CLIENT_SECRET",
        "PRODUCT_DB_API_USER_ID",
      ],
    });
  });

  for (const endpoint of ENDPOINT_KIND.keys()) {
    app.all(endpoint, handleWorkbookApi);
  }

  app.use("/api", (_req, res) => {
    return sendNoStoreJson(res, 404, { error: "Not found." });
  });

  if (process.env.NODE_ENV === "production") {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir, { index: false }));
    app.get("/{*splat}", (_req, res) => {
      const indexHtml = path.join(distDir, "index.html");
      if (!fs.existsSync(indexHtml)) {
        res.status(503).send("Application build not found.");
        return;
      }
      res.sendFile(indexHtml);
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "spa",
    });

    // Serve a WebSocket-free @vite/client shim in middleware mode so CSS hot-injection
    // works while avoiding failed HMR WebSocket connections behind the preview proxy.
    const viteClientShim = `
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url.startsWith(".") && !url.startsWith("/")) return url;
  const pathname = url.replace(/[?#].*$/, "");
  const search = url.slice(pathname.length).replace(/#.*$/, "");
  const hash = url.slice(pathname.length + search.length);
  return pathname + (search ? search + "&" + queryToInject : "?" + queryToInject) + hash;
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`;
    app.get("/@vite/client", (_req, res) => {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.status(200).send(viteClientShim);
    });

    app.use(vite.middlewares);
  }

  app.listen(PORT, HOST, () => {
    const config = resolveBridgeConfig();
    const state = config.configured
      ? `server bridge -> ${config.upstreamHost}`
      : "fail-closed (PRODUCT_DB_API_BASE_URL not configured)";
    console.log(`Product Database IT Clone listening on http://${HOST}:${PORT} [${state}]`);
  });
}

startServer().catch((error) => {
  console.error("Failed to start Product Database IT Clone server:", error);
  process.exit(1);
});
