import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "@std/path";
import { parseCliArgs } from "@/cli-args.ts";
import { cloneMissing } from "@/commands/install-pass.ts";
import type { GitRunner } from "@/git.ts";
import { makeTempDir, runCli } from "./helpers.ts";
import { configure, g, pathsFor, removeTempDir } from "./sweep_helpers.ts";

const names = ["a", "b", "c", "d", "e", "f"];
const manifest = { repositories: names.map((name) => ({ name, url: name })) };

test("install validates parallel flags before touching the workspace", () => {
  assert.throws(
    () => parseCliArgs(["install", "--parallel=8"]),
    /use --forks/i,
  );
  assert.equal(parseCliArgs(["i", "--parallel"]).forks, 4);
  assert.equal(parseCliArgs(["install", "--parallel", "--forks=12"]).forks, 12);
  for (const value of ["+2", "02", "2.0"]) {
    assert.equal(
      parseCliArgs(["install", "--parallel", "--forks", value]).forks,
      2,
    );
  }
  assert.equal(
    parseCliArgs(["install", "--parallel", "--forks=1e2"]).forks,
    100,
  );
  for (const value of ["0", "-1", "1.1", "2x", "9007199254740992", ""]) {
    assert.throws(
      () => parseCliArgs(["install", "--parallel", "--forks", value]),
      /positive integer/,
    );
  }
  assert.throws(
    () => parseCliArgs(["install", "--parallel", "--forks"]),
    /positive integer/,
  );
  assert.throws(
    () => parseCliArgs(["install", "--forks", "2"]),
    /requires --parallel/,
  );
  assert.throws(() => parseCliArgs(["check", "--parallel"]), /require install/);
});

function scriptedGit(failure?: string) {
  const seen = { active: 0, peak: 0, finished: [] as string[] };
  const git: GitRunner = {
    async run([command, name]) {
      assert.equal(command, "clone");
      seen.peak = Math.max(seen.peak, ++seen.active);
      await new Promise((resolve) =>
        setTimeout(resolve, name === "a" ? 40 : 2),
      );
      seen.active--;
      seen.finished.push(name);
      return {
        code: name === failure ? 1 : 0,
        stdout: "",
        stderr: "clone failed",
      };
    },
  };
  return { git, seen };
}

test("install bounds active clones and preserves manifest order", async (t) => {
  const root = await makeTempDir();
  t.after(() => removeTempDir(root));
  for (const [flags, expected] of [
    [[], 1],
    [["--parallel"], 4],
    [["--parallel", "--forks", "2"], 2],
  ] as const) {
    const { git, seen } = scriptedGit();
    const opts = parseCliArgs(["install", ...flags]);
    const rows = await cloneMissing(git, manifest, pathsFor(root), {
      ...opts,
      targets: [],
    });
    assert.equal(seen.peak, expected);
    assert.equal(seen.active, 0);
    assert.deepEqual(
      rows.map((row) => row.name),
      names,
    );
    assert.ok(rows.every((row) => row.state === "CLONED"));
  }
});

test("a blocked path does not stop queued parallel clones", async (t) => {
  const root = await makeTempDir();
  t.after(() => removeTempDir(root));
  await writeFile(join(root, "a"), "blocked");
  const { git, seen } = scriptedGit();
  const rows = await cloneMissing(git, manifest, pathsFor(root), {
    ...parseCliArgs(["install", "--parallel", "--forks", "1"]),
    targets: [],
  });
  assert.equal(rows[0].state, "PATH_BLOCKED");
  assert.deepEqual(seen.finished, names.slice(1));
  assert.ok(rows.slice(1).every((row) => row.state === "CLONED"));
});

test("parallel failures drain active clones and skip queued work; sequential installs continue", async (t) => {
  const root = await makeTempDir();
  t.after(() => removeTempDir(root));
  for (const forks of [2, undefined]) {
    const { git, seen } = scriptedGit("b");
    const rows = await cloneMissing(git, manifest, pathsFor(root), {
      targets: [],
      dryRun: false,
      forks,
    });
    assert.equal(seen.active, 0);
    assert.equal(rows[1].state, "CLONE_FAILED");
    assert.equal(rows[1].detail, "clone failed");
    if (forks) assert.match(rows[2].detail ?? "", /failed/);
    assert.deepEqual(seen.finished.sort(), forks ? ["a", "b"] : names);
    assert.ok(
      rows
        .slice(2)
        .every((row) => row.state === (forks ? "SKIPPED" : "CLONED")),
    );
  }
});

test("parallel dry run honors targets without starting git or creating directories", async (t) => {
  const root = await makeTempDir();
  t.after(() => removeTempDir(root));
  const { git, seen } = scriptedGit();
  const dir = join(root, "repos");
  const rows = await cloneMissing(git, manifest, pathsFor(dir), {
    targets: ["d", "b"],
    dryRun: true,
    forks: 3,
  });
  assert.deepEqual(rows, [
    { name: "b", state: "WOULD_CLONE" },
    { name: "d", state: "WOULD_CLONE" },
  ]);
  assert.equal(seen.peak, 0);
  await assert.rejects(readFile(dir), { code: "ENOENT" });
});

async function installChild(root: string, conflict = false, parallel = true) {
  const source = join(root, "source");
  const child = join(root, "child");
  for (const dir of [source, child]) {
    assert.equal((await g.run(["init", dir])).code, 0);
    await configure(dir);
    const text =
      dir === child
        ? JSON.stringify({
            repositoriesDir: conflict ? ".." : "repos",
            repositories: [{ name: conflict ? "api" : "nested", url: source }],
          })
        : "{}";
    await writeFile(join(dir, "workspace.json"), text);
    await g.run(["add", "workspace.json"], dir);
    assert.equal((await g.run(["commit", "-m", "seed"], dir)).code, 0);
  }
  const file = join(root, "workspace.json");
  await writeFile(
    file,
    JSON.stringify({
      repositories: [{ name: "api", url: source }],
      workspaces: [{ name: "team", url: child }],
    }),
  );
  return runCli([
    "i",
    ...(parallel ? ["--parallel", "--forks", "2"] : []),
    "--manifest",
    file,
  ]);
}

for (const parallel of [true, false])
  test(`${parallel ? "parallel" : "sequential"} install rejects checkout conflicts discovered on a later pass`, async (t) => {
    const root = await makeTempDir();
    t.after(() => removeTempDir(root));
    const result = await installChild(root, true, parallel);
    assert.equal(result.code, 2, result.stderr);
    assert.match(result.stderr, /Duplicate repository checkouts/);
  });

test("parallel install discovers a child manifest after the first pass", async (t) => {
  const root = await makeTempDir();
  t.after(() => removeTempDir(root));
  const result = await installChild(root);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    await readFile(
      join(root, "repos", "team", "repos", "nested", "workspace.json"),
      "utf8",
    ),
    "{}",
  );
});
