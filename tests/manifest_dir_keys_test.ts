import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "@std/path";
import { makeTempDir, runCli } from "./helpers.ts";

test("wspace install resolves repository directory keys in manifests", async (t) => {
  const cases = [
    {
      name: "schema v5 short key without a warning",
      manifest: { schemaVersion: 5, repositoriesDir: "custom-checkouts" },
      expected: "custom-checkouts",
      deprecated: false,
    },
    {
      name: "schema v4 long key with a warning",
      manifest: { schemaVersion: 4, repositoriesDirectory: "legacy-checkouts" },
      expected: "legacy-checkouts",
      deprecated: true,
    },
    {
      name: "short key wins when both keys appear",
      manifest: {
        schemaVersion: 5,
        repositoriesDir: "custom-checkouts",
        repositoriesDirectory: "legacy-checkouts",
      },
      expected: "custom-checkouts",
      deprecated: true,
    },
  ];
  for (const { name, manifest, expected, deprecated } of cases) {
    await t.test(name, async () => {
      const dir = await makeTempDir();
      try {
        const manifestPath = join(dir, "workspace.json");
        await writeFile(
          manifestPath,
          JSON.stringify({ ...manifest, repositories: [] }),
        );
        const result = await runCli(["install", "--manifest", manifestPath]);
        assert.deepEqual(result.code, 0, result.stderr);
        const warnings = result.stderr
          .split(/\r?\n/)
          .filter((line) => line.startsWith("Warning: Manifest "));
        assert.deepEqual(
          warnings,
          deprecated
            ? [
                `Warning: Manifest ${manifestPath}: "repositoriesDirectory" is deprecated. Use "repositoriesDir".`,
              ]
            : [],
        );
        const entries = await readdir(dir);
        assert.deepEqual(entries.sort(), [expected, "workspace.json"].sort());
      } finally {
        await rm(dir, { recursive: true });
      }
    });
  }
});
