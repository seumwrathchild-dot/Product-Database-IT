# Product Database (IT) — Live Deployment & Dependencies

Last updated: `2026-12-29`

## Live URL & Hosting
- **Live URL:** https://product-database-it.seumwrathchild-dot.workers.dev
- **Platform:** Cloudflare Workers (Static Assets, SPA fallback)
- **Worker Name:** `product-database-it`
- **Account Subdomain:** `seumwrathchild-dot.workers.dev`
- **Current Deployed Version ID:** `1e104b1a-4b70-4de7-914c-4a5d84f8e2a1`
- **Compatibility Date:** `2026-12-29`
- **Observability:** Logs & traces enabled (`observability.enabled: true`, `observability.traces.enabled: true`)
- **Build Entry / Output:** Vite 8 + React 19 PWA (`src/App.tsx` → `dist/`)
- **Config File:** `wrangler.static.jsonc`

> Note: `npm run build` builds the live **Vite + Firebase + Google Drive PWA** (`src/App.tsx`). The alternate `vinext` SSR entrypoint (`app/page.tsx`) still references the legacy ChatGPT Sign-In starter and is **not** what is deployed live.

---

## Dependencies & Connected Services

### 1. Cloudflare
- **Workers:** `product-database-it` (serves `dist/` static assets with `not_found_handling: "single-page-application"`)
- **D1 Database (created & migrated for optional `vinext` backend):**
  - Name: `product-database-it`
  - Binding: `DB`
  - Database ID: `59b70b27-a309-4b92-b82a-b80dbf0e0dc1`
  - Applied Drizzle Migrations (`drizzle/0000`–`0003`):
    - `Repair Imports`, `Repair Table`
    - `Sales Imports`, `Sales Table`
    - `Replacement Imports`, `Replacement Table`

### 2. Firebase (Auth & Firestore)
- **Config file:** `firebase-applet-config.json`
- **Project ID:** `even-instrument-plhpf`
- **Auth Domain:** `even-instrument-plhpf.firebaseapp.com`
- **Storage Bucket:** `even-instrument-plhpf.firebasestorage.app`
- **Firestore Database ID:** `ai-studio-productdatabasei-0ab2e644-0f47-44ff-a03e-0b42e3e91a57`
- **Authentication:** Google Sign-In (`firebase/auth` `signInWithPopup`)
- **Authorized Domain Reminder:** Ensure `product-database-it.seumwrathchild-dot.workers.dev` is listed in **Firebase Console → Authentication → Settings → Authorized domains**.

### 3. Google Drive (Workbook Loading)
- Uses OAuth access token obtained during Google Sign-In (`app/firebase-provider.tsx`) to read Excel workbooks directly from Google Drive.
- Client-side Excel parsing runs via `public/read-workbook.js` and `public/sheetjs-0.20.3.js`.

### 4. PWA / Offline Support
- Built with `vite-plugin-pwa` (`manifest.webmanifest`, `sw.js`, Workbox precache).
- Offline status indicator via `OfflineIndicator` (`app/pwa-controls.tsx`).

---

## How to Redeploy

```bash
npm install
npm run build
npx wrangler deploy --config wrangler.static.jsonc
```

## Related Live App
- **Product Database (Cellphone):** https://product-database-cellphone.seumwrathchild-dot.workers.dev
  - Repo: https://github.com/seumwrathchild-dot/Product-Database-Cellphone
  - D1 Database: `product-database-cellphone` (`75fb9d37-207a-48c2-8b27-018d9b0609ed`)
  - Netlify (NEVADA Cellphone): https://nevada-cellphone.netlify.app
