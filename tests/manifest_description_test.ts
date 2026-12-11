import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "@std/path";
import { validateManifestText } from "@/manifest.ts";
import { makeTempDir, runCli } from "./helpers.ts";

test("manifest objects preserve descriptions alongside URL and owner resolution", () => {
  const manifest = validateManifestText(
    JSON.stringify({
      schemaVersion: 4,
      owner: "acme",
      repositories: [
        "plain",
        { name: "tools", owner: "acme" },
        {
          name: "sdk",
          url: "https://example.com/sdk.git",
          description: "Core SDK",
        },
        { name: "client", owner: "acme", description: "" },
      ],
    }),
    "workspace.json",
  );
  assert.deepEqual(manifest.repositories, [
    { name: "plain", url: "https://github.com/acme/plain" },
    { name: "tools", url: "https://github.com/acme/tools" },
    {
      name: "sdk",
      url: "https://example.com/sdk.git",
      description: "Core SDK",
    },
    { name: "client", url: "https://github.com/acme/client", description: "" },
  ]);
});

test("manifest rejects non-string descriptions with the entry location", () => {
  for (const collection of ["repositories", "workspaces"]) {
    for (const description of [null, 42, true, {}]) {
      const manifest = {
        repositories: [],
        [collection]: [{ name: "test", owner: "acme", description }],
      };
      assert.throws(
        () => validateManifestText(JSON.stringify(manifest), "workspace.json"),
        {
          message: `Manifest workspace.json: ${collection}[0]: "description" must be a string when present.`,
        },
      );
    }
  }
});

test("wspace check shows descriptions in its table and JSON rows", async () => {
  const dir = await makeTempDir();
  try {
    const manifestPath = join(dir, "workspace.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        schemaVersion: 4,
        owner: "acme",
        repositories: [
          "plain",
          { name: "sdk", owner: "acme", description: "Core SDK" },
        ],
        workspaces: [
          { name: "platform", owner: "acme", description: "Platform projects" },
        ],
      }),
    );
    await mkdir(join(dir, "repos", "platform"), { recursive: true });

    const args = ["check", "--manifest", manifestPath];
    const json = await runCli([...args, "--json"]);
    assert.equal(json.code, 1, json.stderr);
    const rows: unknown = JSON.parse(json.stdout);
    assert.deepEqual(rows, [
      { name: "plain", path: join(dir, "repos", "plain"), state: "MISSING" },
      {
        name: "sdk",
        path: join(dir, "repos", "sdk"),
        state: "MISSING",
        description: "Core SDK",
      },
      {
        name: "platform",
        path: join(dir, "repos", "platform"),
        state: "INVALID",
        detail: `Workspace repository "platform" at ${join(dir, "repos", "platform")} is not a Git repository`,
        description: "Platform projects",
      },
    ]);
    const table = await runCli(args);
    assert.equal(table.code, 1, table.stderr);
    assert.match(table.stdout, /sdk[^\n]+Core SDK/);
    assert.match(table.stdout, /platform[^\n]+Platform projects/);

    await writeFile(
      manifestPath,
      JSON.stringify({ owner: "acme", repositories: ["plain"] }),
    );
    const unannotated = await runCli(args);
    assert.equal(unannotated.code, 1, unannotated.stderr);
    assert.doesNotMatch(unannotated.stdout, /description/);
  } finally {
    await rm(dir, { recursive: true });
  }
});
