import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { basename, join } from "@std/path";
import type { GitResult, GitRunner } from "@/git.ts";
import { REPOSITORY_CONCURRENCY } from "@/pool.ts";
import { collectStatus } from "@/status.ts";
import { runUpdate } from "@/update.ts";
import { makeTempDir } from "./helpers.ts";
import { pathsFor, removeTempDir } from "./sweep_helpers.ts";

// `check` and `update` work on repositories side by side but report them in
// manifest order. Git is scripted, so only the scheduling is under test.

const NAMES = Array.from({ length: 20 }, (_, i) => `repo-${i}`);
const CLEAN = [
  "# branch.head main",
  "# branch.upstream origin/main",
  "# branch.ab +0 -0",
].join("\n");

/** Answers like a clean checkout, slowest for the first repo in the list. */
function scripted(slowCommand: string) {
  const seen = { running: 0, peak: 0 };
  const g: GitRunner = {
    async run(args: string[], cwd = ""): Promise<GitResult> {
      if (args.includes(slowCommand)) {
        seen.peak = Math.max(seen.peak, ++seen.running);
        const delay = NAMES.length - NAMES.indexOf(basename(cwd));
        await new Promise((resolve) => setTimeout(resolve, delay));
        seen.running--;
      }
      const stdout = args[0] === "symbolic-ref" ? "origin/main" : CLEAN;
      return { code: 0, stdout, stderr: "" };
    },
  };
  return { g, seen };
}

async function withCheckouts(
  run: (
    manifest: { repositories: { name: string; url: string }[] },
    dir: string,
  ) => Promise<void>,
) {
  const dir = await makeTempDir();
  try {
    for (const name of NAMES) {
      await mkdir(join(dir, name, ".git"), { recursive: true });
    }
    const repositories = NAMES.map((name) => ({ name, url: "u" }));
    await run({ repositories }, dir);
  } finally {
    await removeTempDir(dir);
  }
}

test("check inspects repositories side by side, in manifest order", () =>
  withCheckouts(async (manifest, dir) => {
    const { g, seen } = scripted("status");
    const rows = await collectStatus(g, manifest, pathsFor(dir), {
      includeRoot: false,
    });
    assert.deepEqual(
      rows.map((row) => row.name),
      NAMES,
    );
    assert.deepEqual(seen.peak, REPOSITORY_CONCURRENCY);
  }));

test("update fetches repositories side by side, in manifest order", () =>
  withCheckouts(async (manifest, dir) => {
    const { g, seen } = scripted("fetch");
    const actions = await runUpdate(g, manifest, pathsFor(dir), {
      includeRoot: false,
    });
    assert.deepEqual(
      actions.map((action) => action.name),
      NAMES,
    );
    assert.deepEqual(seen.peak, REPOSITORY_CONCURRENCY);
  }));
