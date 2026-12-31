import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "@std/path";
import { pathExists } from "@/runtime.ts";
import { makeTempDir, runCli } from "./helpers.ts";
import {
  addMergedWorktree,
  commitFile,
  g,
  makeRepoWithMain,
  removeTempDir,
} from "./sweep_helpers.ts";

test("sweep keeps a local entry that is a worktree of a managed repository", async (t) => {
  const root = await makeTempDir();
  t.after(() => removeTempDir(root));
  const repos = join(root, "repos");
  await mkdir(repos);
  const api = await makeRepoWithMain(repos, "api");
  await writeFile(join(api, ".git", "info", "exclude"), ".env\n");
  // Both are merged. Only `notes` is registered.
  await addMergedWorktree(api, repos, "feat/other");
  const notes = join(repos, "notes");
  const added = await g.run(["worktree", "add", "-b", "notes", notes], api);
  assert.equal(added.code, 0, added.stderr);
  await commitFile(notes, "notes.txt");
  const landed = [
    ["pull", "--rebase", "origin", "main"],
    ["push", "origin", "HEAD:main"],
  ];
  for (const args of landed) {
    const result = await g.run(args, notes);
    assert.equal(result.code, 0, result.stderr);
  }
  await writeFile(join(notes, ".env"), "SECRET\n");

  const file = join(root, "workspace.json");
  const manifest = {
    repositories: [
      { name: "api", url: join(repos, "api.git"), tags: ["code"] },
      { name: "notes", local: true },
    ],
  };
  await writeFile(file, JSON.stringify(manifest));
  const sweep = async (...flags: string[]) => {
    const args = ["sweep", "--offline", "--json", ...flags];
    const result = await runCli([...args, "--manifest", file]);
    assert.equal(result.code, 0, result.stderr);
    const rows: { kind: string; branch?: string }[] = JSON.parse(result.stdout);
    return Object.fromEntries(rows.map((row) => [row.branch, row.kind]));
  };

  const dry = { "feat/other": "WOULD_REMOVE", notes: "SKIP_LOCAL" };
  assert.deepEqual(await sweep("--dry-run"), dry);
  const swept = { "feat/other": "SKIPPED_REMOTE", notes: "SKIP_LOCAL" };
  assert.deepEqual(await sweep(), swept);
  // A scope that leaves the local entry out does not leave it unprotected.
  for (const flags of [["--force"], ["--force", "--tags", "code"]]) {
    assert.deepEqual(await sweep(...flags), { notes: "SKIP_LOCAL" });
    assert.equal(await pathExists(join(notes, ".env")), true);
  }
});
