import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `npm run dev:ui` serves the UI with hot reload and proxies the API to a running `homfy serve`.
export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  plugins: [react()],
  build: { outDir: "../dist/ui", emptyOutDir: true },
  server: {
    proxy: { "/api": { target: `http://127.0.0.1:${process.env.HOMFY_PORT ?? 7331}`, changeOrigin: true } },
  },
});
