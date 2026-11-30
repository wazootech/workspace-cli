import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "@std/path";
import { readText } from "./helpers.ts";

// A compiled Bun binary loads `.env` and `bunfig.toml` from the directory it
// runs in unless the build says otherwise, and a `bunfig.toml` preload is code.
// `wspace` runs inside whatever repository its user is standing in.

test("the compiled binary ignores configuration in the current directory", async () => {
  const path = join(import.meta.dirname ?? ".", "..", "package.json");
  const manifest = JSON.parse(await readText(path)) as {
    scripts: Record<string, string>;
  };
  const flags = manifest.scripts.build.split(" ");
  assert(flags.includes("--compile"));
  assert(flags.includes("--no-compile-autoload-dotenv"));
  assert(flags.includes("--no-compile-autoload-bunfig"));
});
