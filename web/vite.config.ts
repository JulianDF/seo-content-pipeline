import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Dev only: the API checks that Origin matches its own address, so the proxy presents it.
const api = process.env.API_URL ?? "http://localhost:3917";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": { target: api, changeOrigin: true, headers: { origin: api } },
      "/media": { target: api, changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // CSP allows fonts and images from 'self' only for fonts: never inline assets as data: URIs.
    assetsInlineLimit: 0,
    // Browsers with native light-dark(), color-mix() and relative colours. Older targets make
    // the CSS minifier polyfill light-dark() with root-level variables, which breaks
    // per-element themes (data-theme on a subtree).
    cssTarget: ["chrome125", "edge125", "firefox128", "safari18"],
  },
});
