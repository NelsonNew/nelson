import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// In dev we run two processes (spec / M3 plan): Vite here and apps/server on
// PORT (default 5599). The PWA fetches the API from its own origin, so proxy
// the server's paths through Vite. In prod the server serves apps/web/dist via
// @fastify/static from the same origin — no proxy involved.
const serverPort = process.env.PORT ?? "5599";
const target = `http://localhost:${serverPort}`;
const apiPaths = ["/api", "/generate", "/usage", "/trends", "/deepdive"];

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg"],
      // Workbox's default globs omit fonts; add woff2 so the self-hosted
      // Spline Sans (Mono) faces are precached and the PWA renders offline.
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
      },
      manifest: {
        name: "nelson",
        short_name: "nelson",
        description: "Dein lokaler KI-Performance-Coach.",
        lang: "de",
        theme_color: "#080B11",
        background_color: "#080B11",
        display: "standalone",
        start_url: "/",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
    }),
  ],
  server: {
    proxy: Object.fromEntries(
      apiPaths.map((p) => [p, { target, changeOrigin: true }]),
    ),
  },
});
