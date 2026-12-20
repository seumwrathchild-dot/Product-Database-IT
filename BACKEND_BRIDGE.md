# Server-Side API Bridge Configuration (Product Database IT Clone)

## Why AI Studio Preview Fails Closed by Default

The imported **Product Database (IT)** application targets OpenAI Sites / Vinext on Cloudflare Workers with:

- A Cloudflare D1 database binding (`env.DB`, configured in `.openai/hosting.json` and accessed by `db/index.ts` and `lib/workbook-api.ts`).
- Dispatch-owned ChatGPT authentication headers (`oai-authenticated-user-id` / `oai-authenticated-user-email`, checked in `app/page.tsx` and `lib/workbook-api.ts`).

AI Studio Preview runs on Node.js and does not have access to your existing Cloudflare D1 `DB` binding or OpenAI Sites dispatch authentication. To avoid creating a replacement database or faking connectivity, `server.ts` fails closed with HTTP `503` (`BACKEND_NOT_CONFIGURED`) on `/api/repairs`, `/api/sales`, and `/api/replacements` unless a secure server-side API bridge is configured.

## What Runs in AI Studio Preview Right Now

- The real imported workspace UI (`app/product-workspace.tsx` and `app/globals.css`) for **Repair**, **Sales**, and **Replacement** workflows.
- Single-file (`Add File`) and folder/immediate-subfolder (`Add Folders`) selection and queueing (`lib/repair-folders.ts`).
- Client-side Excel workbook reading via the imported Web Worker (`public/read-repair.js` + `public/sheetjs-0.20.3.js`):
  - SHA-256 workbook hashing.
  - First-worksheet parsing, header normalization, and column alias matching.
  - Required-column validation for Repair, Sales, and Replacement workbooks.
  - Automatic skipping and counting of Sales rows whose `Product` column is `N/A`.
- Table expand/collapse, search inputs, pagination controls, and record detail modals (fail closed with clear `503` error states until bridged).

## Connecting to the Existing Backend via Server-Side Bridge

All bridge settings live strictly in **server-side environment variables** (AI Studio **Settings -> Secrets**). Never place credentials in client code, `VITE_*` variables, or source control.

| Variable | Required | Purpose |
| --- | --- | --- |
| `PRODUCT_DB_API_BASE_URL` | Yes | Public `https://` origin (no credentials, query string, or private/loopback host) of an authorized upstream API bridge exposing `/api/repairs`, `/api/sales`, and `/api/replacements` backed by your existing Cloudflare D1 `DB` binding. |
| `PRODUCT_DB_API_AUTH_TOKEN` | Optional | Server-only Bearer token sent as `Authorization: Bearer <token>` to your upstream bridge. |
| `PRODUCT_DB_API_CF_ACCESS_CLIENT_ID` | Optional | Cloudflare Access service token client ID (`CF-Access-Client-Id`), paired with the secret below. |
| `PRODUCT_DB_API_CF_ACCESS_CLIENT_SECRET` | Optional | Cloudflare Access service token secret (`CF-Access-Client-Secret`). |
| `PRODUCT_DB_API_USER_ID` | Optional | Server-only workspace user ID forwarded as `oai-authenticated-user-id` if your private bridge requires a scoped user key. |

### Safeguards Enforced by `server.ts`

- Only the three allowlisted workbook routes (`/api/repairs`, `/api/sales`, `/api/replacements`) are proxied.
- Upstream URLs must use `https://` and reject loopback, private network, and cloud metadata hosts.
- `GET` forwards only sanitized `q` (max 120 chars) and positive-integer `before` cursor parameters.
- `POST` enforces same-origin checks, `application/json` content type, the original `800_000`-byte body limit, schema validation, and the Sales `Product !== "N/A"` rule before forwarding.
- Original Cloudflare/Vinext files (`app/page.tsx`, `app/api/*/route.ts`, `db/index.ts`, `db/schema.ts`, `drizzle/*`, `worker/index.ts`, and `vite.vinext.config.ts`) remain preserved in the repository.
