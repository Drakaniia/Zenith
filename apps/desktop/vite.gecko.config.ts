import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));

// Independent browser-chrome entry: no Tauri bootstrap, PDF resources, HTML
// entry, or module loader. Use tree fragments (no HTML parsing in chrome).
export default defineConfig({
  root: path("."),
  publicDir: false,
  plugins: [svelte({ compilerOptions: { fragments: "tree", discloseVersion: false } })],
  resolve: { alias: { $platform: path("./src/platform") } },
  build: {
    target: "firefox140",
    outDir: path("./dist-gecko"),
    emptyOutDir: true,
    modulePreload: false,
    sourcemap: false,
    lib: { entry: path("./src/app/gecko-main.ts"), formats: ["iife"], name: "ZenithShell", fileName: () => "zenith-shell.js", cssFileName: "zenith-shell" },
  },
});
