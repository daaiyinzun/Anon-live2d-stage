import { defineConfig } from "vite";

export default defineConfig({
  root: "preview",
  base: "./",
  build: {
    target: "chrome83",
    outDir: "../preview-build",
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    port: 4178,
  },
});
