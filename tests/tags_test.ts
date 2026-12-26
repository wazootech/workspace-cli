import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "@std/path";
import { validateManifestText } from "@/manifest.ts";
import { makeTempDir, runCli } from "./helpers.ts";

const api = { name: "api", owner: "acme", tags: ["backend", "memory"] };
const worker = {
  name: "worker",
  url: "https://example.com/worker.git",
  tags: ["backend"],
};

test("invalid tags identify the manifest entry", () => {
  for (const collection of ["repositories", "workspaces"]) {
    for (const tags of [null, "backend", [42], ["  "], ["a,b"]]) {
      const doc = { repositories: [], [collection]: [{ ...api, tags }] };
      assert.throws(
        () => validateManifestText(JSON.stringify(doc), "workspace.json"),
        new RegExp(collection + "\\[0\\].*tags"),
      );
    }
  }
});

test("tags lose their surrounding whitespace", () => {
  const doc = { repositories: [{ ...api, tags: [" backend "] }] };
  const manifest = validateManifestText(JSON.stringify(doc), "workspace.json");
  assert.deepEqual(manifest.repositories[0].tags, ["backend"]);
});

test("check reports declared tags and intersects tag and workspace filters", async (t) => {
  const root = await makeTempDir();
  t.after(() => rm(root, { recursive: true, force: true }));
  const team = join(root, "repos", "team");
  await mkdir(join(team, ".git"), { recursive: true });
  await mkdir(join(root, "repos", "stray"));
  const file = join(root, "workspace.json");
  await writeFile(
    file,
    JSON.stringify({
      schemaVersion: 4,
      owner: "acme",
      repositories: [api, "plain"],
      workspaces: [{ name: "team", owner: "acme", tags: ["group"] }],
    }),
  );
  await writeFile(
    join(team, "workspace.json"),
    JSON.stringify({ schemaVersion: 4, repositories: [worker, api] }),
  );
  const check = async (...args: string[]) => {
    const result = await runCli([
      "check",
      "--json",
      "--manifest",
      file,
      ...args,
    ]);
    assert.equal(result.code, 1, result.stderr);
    return JSON.parse(result.stdout) as {
      name: string;
      tags?: string[];
      path: string;
    }[];
  };
  const rows = await check();
  assert.deepEqual(rows.find((row) => row.name === "worker")?.tags, [
    "backend",
  ]);
  assert.deepEqual(rows.find((row) => row.name === "team")?.tags, ["group"]);
  assert.equal(rows.find((row) => row.name === "plain")?.tags, undefined);
  const scoped = await check(
    "--workspace",
    "team",
    "--tags",
    "backend",
    "--tags",
    "memory",
  );
  assert.deepEqual(
    scoped.map((row) => row.path),
    [join(team, "repos", "api")],
  );
  assert.deepEqual(
    (await check("--tags", "group")).map((row) => row.name),
    ["team"],
  );
  const empty = await runCli([
    "check",
    "--manifest",
    file,
    "--json",
    "--strict",
    "--tags",
    "unknown",
  ]);
  assert.equal(empty.code, 0, empty.stderr);
  assert.deepEqual(JSON.parse(empty.stdout), []);
});

test("tagged install, update and sweep exclude the root and unselected entries", async (t) => {
  const root = await makeTempDir();
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "workspace.json");
  await writeFile(
    file,
    JSON.stringify({ schemaVersion: 4, repositories: [api, worker] }),
  );
  const args = [
    "--manifest",
    file,
    "--tags",
    "backend,memory",
    "--dry-run",
    "--json",
  ];
  await mkdir(join(root, ".git"));
  for (const command of ["install", "i", "update", "sweep"]) {
    if (command === "sweep") {
      for (const name of ["api", "worker"])
        await mkdir(join(root, "repos", name, ".git"), { recursive: true });
    }
    const result = await runCli([command, ...args]);
    assert.equal(result.code, 0, result.stderr);
    const rows = JSON.parse(result.stdout) as { name: string }[];
    assert.deepEqual(
      rows.map((row) => row.name),
      ["api"],
      command,
    );
  }
  const excluded = await runCli(["install", "worker", ...args]);
  assert.equal(excluded.code, 1);
  assert.match(excluded.stdout, /UNKNOWN_REPO/);
});

test("empty tag filters fail before any repository action", async () => {
  for (const value of ["", "one, ", ",two"]) {
    const result = await runCli(["update", "--dry-run", "--tags", value]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /--tags requires/);
  }
});

test("unsupported filters cannot silently widen a command", async () => {
  const expr = await runCli(["sweep", "--dry-run", "--tags-expr", "a || b"]);
  assert.equal(expr.code, 2);
  assert.match(expr.stderr, /--tags-expr is not supported/);
  const unsupported = await runCli([
    "remove",
    "api",
    "--dry-run",
    "--tags",
    "backend",
  ]);
  assert.equal(unsupported.code, 2);
  assert.match(unsupported.stderr, /--tags is not supported by remove/);
});
