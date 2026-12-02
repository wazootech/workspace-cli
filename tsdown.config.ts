import { defineConfig } from "tsdown";

// Everything the CLI uses beyond `node:` builtins is bundled: the `@std`
// packages live on JSR, which npm users cannot install from.
export default defineConfig({
  entry: { index: "./src/mod.ts", cli: "./src/cli-entry.ts" },
  format: "esm",
  platform: "node",
  dts: true,
  outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
});
