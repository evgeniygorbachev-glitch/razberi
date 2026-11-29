import { defineConfig } from "vite";
import { offlineShell } from "./build/offline-shell.js";

export default defineConfig({
  base: "./",
  server: { host: "127.0.0.1" },
  plugins: [offlineShell()],
});
