import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig, type UserConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig(async (env): Promise<UserConfig> => {
  if (process.env.USE_VINEXT === "1") {
    const vinextConfig = (await import("./vite.vinext.config")).default;
    return typeof vinextConfig === "function" ? vinextConfig(env) : vinextConfig;
  }

  return {
    plugins: [
      react(),
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: [
          "favicon.svg",
          "apple-touch-icon.png",
          "app-icon-192.png",
          "app-icon-512.png",
          "app-icon-maskable-512.png",
        ],
        manifest: {
          id: "/",
          name: "Product Database (IT)",
          short_name: "Product IT",
          description:
            "IT Repair, Sales, Replacement, and Model Quality Reporting Workspace",
          theme_color: "#102e34",
          background_color: "#f3f6f7",
          display: "standalone",
          scope: "/",
          start_url: "/",
          icons: [
            {
              src: "/app-icon-192.png",
              sizes: "192x192",
              type: "image/png",
              purpose: "any",
            },
            {
              src: "/app-icon-512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "any",
            },
            {
              src: "/app-icon-maskable-512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "maskable",
            },
          ],
        },
        workbox: {
          globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          navigateFallback: "/index.html",
          navigateFallbackDenylist: [/^\/api\//, /^\/__\//],
        },
        devOptions: {
          enabled: true,
          type: "module",
        },
      }),
    ],
    publicDir: "public",
    resolve: {
      alias: {
        "@": path.resolve(process.cwd(), "."),
      },
    },
    server: {
      host: "0.0.0.0",
      allowedHosts: true,
      hmr: false,
      ws: false,
      watch: process.env.DISABLE_HMR === "true" ? null : {},
    },
  };
});
