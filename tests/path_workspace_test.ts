import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join, relative } from "@std/path";
import { makeTempDir, runCli } from "./helpers.ts";

async function writeManifest(dir: string, body: object): Promise<void> {
  await mkdir(join(dir, ".git"), { recursive: true });
  await writeFile(
    join(dir, "workspace.json"),
    JSON.stringify({
      schemaVersion: 4,
      owner: "acme",
      workspacesDirectory: "workspaces",
      ...body,
    }),
  );
}

/** Build a root, child and grandchild with identically named checkouts. */
async function workspaceFixture() {
  const root = await makeTempDir();
  const team = join(root, "workspaces", "team");
  const nested = join(team, "workspaces", "nested");
  for (const [dir, workspaces] of [
    [root, ["team", "missing"]],
    [team, ["nested"]],
    [nested, []],
  ] as const) {
    await writeManifest(dir, { repositories: ["engine"], workspaces });
    await mkdir(join(dir, "repos", "engine", ".git"), { recursive: true });
    await mkdir(join(dir, "tools", "engine-old"), { recursive: true });
  }
  const search = (query: string, workspace: string, ...args: string[]) =>
    runCli([
      "path",
      query,
      "--workspace",
      workspace,
      "--manifest",
      join(root, "workspace.json"),
      ...args,
    ]);
  return { root, team, nested, search };
}

test("path scopes exact and fuzzy matches to direct and nested workspaces", async (t) => {
  const { root, team, nested, search } = await workspaceFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, dir] of [
    ["team", team],
    ["nested", nested],
  ] as const) {
    const exact = await search("engine", name);
    assert.equal(exact.code, 0, exact.stderr);
    assert.equal(exact.stdout, join(dir, "repos", "engine"));
    const fuzzy = await search("engin", name, "--json");
    assert.equal(fuzzy.code, 0, fuzzy.stderr);
    const rows: { rel: string }[] = JSON.parse(fuzzy.stdout);
    assert.deepEqual(
      rows.map((row) => row.rel),
      [
        relative(root, join(dir, "repos", "engine")),
        relative(root, join(dir, "tools", "engine-old")),
      ],
    );
  }
});

test("path never falls back to root for unknown or uncloned workspaces", async (t) => {
  const { root, search } = await workspaceFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ["unknown", "missing"]) {
    const result = await search("engine", name);
    assert.deepEqual(
      [result.code, result.stdout, result.stderr],
      [1, "", `Workspace "${name}" not found`],
    );
  }
});

test("path excludes the selected root and its manifest file", async (t) => {
  const { root, search } = await workspaceFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const query of ["nested", "workspace.json"]) {
    const result = await search(query, "nested");
    assert.deepEqual(
      [result.code, result.stdout, result.stderr],
      [1, "", `No match for "${query}"`],
    );
  }
});

test(
  "path keeps sibling matches when a directory is unreadable",
  {
    skip: process.platform === "win32" || process.getuid?.() === 0,
  },
  async () => {
    const root = await makeTempDir();
    const locked = join(root, "locked");
    try {
      await writeManifest(root, { repositories: [] });
      await mkdir(locked, { mode: 0 });
      await mkdir(join(root, "tools", "engine"), { recursive: true });
      const result = await runCli([
        "path",
        "engine",
        "--manifest",
        join(root, "workspace.json"),
      ]);
      assert.deepEqual(
        [result.code, result.stdout.trim()],
        [0, join(root, "tools", "engine")],
      );
    } finally {
      await chmod(locked, 0o700);
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("help aligns check and documents path scoping", async () => {
  const { stdout } = await runCli(["--help"]);
  assert.match(stdout, /^  wspace check /m);
  assert.match(stdout, /^  wspace path .*\[--workspace <name>\]/m);
});
