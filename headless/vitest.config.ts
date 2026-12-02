import { resolve } from "node:path"
import { defineConfig } from "vitest/config"
import { upstreamPatchPlugin } from "./src/build/upstreamPatches.ts"

export default defineConfig({
  plugins: [upstreamPatchPlugin(resolve(__dirname, "../client/src"))],
  resolve: {
    alias: [
      { find: /^vscode$/, replacement: resolve(__dirname, "src/vscode/index.ts") },
      // upstream's client sources, as in the tsdown build
      { find: /^upstream:(.*)$/, replacement: resolve(__dirname, "../client/src/$1") },
      // a dependency exactly as upstream's client resolves it (same module instance)
      { find: /^upstream-dep:(.*)$/, replacement: resolve(__dirname, "../client/node_modules/$1") }
    ]
  },
  test: { globals: true, include: ["src/**/*.test.ts"] }
})
