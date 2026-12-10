/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error node:process without @types/node
import process from "node:process";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(() => ({
  plugins: [react()],
  test: {
    pool: "threads",
    maxWorkers: process.platform === "win32" ? 4 : undefined,
    environment: "jsdom",
    setupFiles: ["./src/testSetup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
  clearScreen: false,
  server: {
    port: 1435,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1436,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**", "**/docs/**", "**/output/**"],
    },
  },
}));
