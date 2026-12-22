import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "@std/path";
import { pathExists } from "@/runtime.ts";
import { makeTempDir, runCli } from "./helpers.ts";
import { configure, g, removeTempDir } from "./sweep_helpers.ts";

async function seedRepository(dir: string, manifest: unknown): Promise<void> {
  assert.equal((await g.run(["init", dir])).code, 0);
  await configure(dir);
  await writeFile(join(dir, "workspace.json"), JSON.stringify(manifest));
  await g.run(["add", "."], dir);
  assert.equal((await g.run(["commit", "-m", "seed"], dir)).code, 0);
}

/** Install a workspace whose first entry is `first`, and list what arrived. */
async function installAfter(
  root: string,
  first: Record<string, unknown>,
  flags: string[],
) {
  const source = join(root, "source");
  const child = join(root, "child");
  await seedRepository(source, {});
  const nested = { name: "nested", url: source };
  await seedRepository(child, { repositories: [nested] });
  const file = join(root, "workspace.json");
  const manifest = {
    repositories: [first, { name: "api", url: source }],
    workspaces: [{ name: "team", url: child }],
  };
  await writeFile(file, JSON.stringify(manifest));
  const result = await runCli(["install", ...flags, "--manifest", file]);
  const cloned = await Promise.all(
    ["api", "team", "team/repos/nested"].map((path) =>
      pathExists(join(root, "repos", path, ".git")),
    ),
  );
  return { ...result, cloned };
}

for (const flags of [
  [],
  ["--parallel", "--forks", "1"],
  ["--parallel"],
  ["--force"],
]) {
  const command = ["install", ...flags].join(" ");
  test(`${command} reaches child workspaces past a missing local checkout`, async (t) => {
    const root = await makeTempDir();
    t.after(() => removeTempDir(root));
    const notes = { name: "notes", local: true };
    const result = await installAfter(root, notes, flags);
    assert.deepEqual(result.cloned, [true, true, true], result.stdout);
    assert.match(result.stdout, /MISSING/);
    assert.doesNotMatch(result.stdout, /SKIPPED/);
    assert.equal(result.code, 1, "the workspace is still incomplete");
  });
}

test("a failed clone still ends the install before child workspaces", async (t) => {
  const root = await makeTempDir();
  t.after(() => removeTempDir(root));
  const broken = { name: "broken", url: join(root, "nowhere") };
  const result = await installAfter(root, broken, []);
  assert.deepEqual(result.cloned, [true, true, false], result.stdout);
  assert.equal(result.code, 1);
});
