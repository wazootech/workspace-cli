import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "@std/path";
import { validateManifestText } from "@/manifest.ts";
import { runProcess } from "@/runtime.ts";
import { makeTempDir, readText, runCli } from "./helpers.ts";

test("local entries exclude remote fields and custom paths", () => {
  for (const extra of [
    { url: "u" },
    { owner: "acme" },
    { host: "example.org" },
    { path: "elsewhere" },
    { local: false },
    { local: "true" },
  ]) {
    const doc = { repositories: [{ name: "notes", local: true, ...extra }] };
    assert.throws(
      () => validateManifestText(JSON.stringify(doc), "workspace.json"),
      /local/,
    );
  }
});

test("ownerless workspace checks local Git state without an upstream", async (t) => {
  const root = await makeTempDir();
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "workspace.json");
  const cli = (...args: string[]) =>
    runCli([...args, "--manifest", file, "--json"]);
  assert.equal((await cli("init", "--local", "notes")).code, 0);
  const missing = await cli("check");
  assert.equal(missing.code, 1);
  assert.equal(JSON.parse(missing.stdout)[0].state, "MISSING");
  for (const flags of [[], ["--force", "--dry-run"]]) {
    const install = await cli("install", ...flags);
    assert.equal(install.code, 1);
    assert.match(install.stdout, /No remote to clone/);
  }
  const dir = join(root, "repos", "notes");
  await mkdir(dir);
  const blocked = await cli("install", "--force");
  assert.equal(JSON.parse(blocked.stdout)[0].state, "PATH_BLOCKED");
  assert.equal(JSON.parse((await cli("check")).stdout)[0].state, "INVALID");
  assert.equal((await runProcess("git", ["init", dir])).code, 0);
  const clean = await cli("check");
  assert.equal(clean.code, 0, clean.stdout + clean.stderr);
  assert.equal(JSON.parse(clean.stdout)[0].state, "CLEAN");
  assert.equal(JSON.parse((await cli("install")).stdout)[0].state, "EXISTS");
  await writeFile(join(dir, "draft"), "work");
  const dirty = await cli("check");
  assert.equal(dirty.code, 1);
  assert.equal(JSON.parse(dirty.stdout)[0].state, "DIRTY");
  assert.equal(JSON.parse((await cli("update")).stdout)[0].kind, "SKIP_LOCAL");
  assert.deepEqual(JSON.parse((await cli("sweep", "--dry-run")).stdout), []);
});

test("add --local ignores inherited owner and rejects conflicting names and flags", async (t) => {
  const root = await makeTempDir();
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "workspace.json");
  const cli = (...args: string[]) => runCli([...args, "--manifest", file]);
  await writeFile(file, '{"schemaVersion":4,"repositories":[]}');
  const bare = await cli("add", "notes");
  assert.equal(bare.code, 2);
  assert.match(bare.stderr, /--local/);
  assert.doesNotMatch(bare.stderr, /undefined/);
  const original = '{"schemaVersion":4,"owner":"acme","repositories":[]}';
  await writeFile(file, original);
  for (const flags of [
    ["--create"],
    ["--url", "https://example.org"],
    ["--owner", "org"],
  ]) {
    assert.equal((await cli("add", "notes", "--local", ...flags)).code, 2);
  }
  assert.equal((await cli("add", "acme/notes", "--local")).code, 2);
  const preview = await cli("add", "notes", "--local", "--dry-run", "--json");
  assert.deepEqual(JSON.parse(preview.stdout), [
    { name: "notes", action: "WOULD_ADD" },
  ]);
  assert.equal(await readText(file), original);
  const add = await cli("add", "notes", "--local");
  assert.equal(add.code, 0, add.stderr);
  assert.doesNotMatch(add.stdout, /clone/);
  assert.deepEqual(JSON.parse(await readText(file)).repositories, [
    { name: "notes", local: true },
  ]);
  assert.equal((await cli("add", "notes")).code, 2);
  assert.equal((await cli("remove", "notes")).code, 0);
});

test("mixed manifests still clone and inspect remote entries", async (t) => {
  const root = await makeTempDir();
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "workspace.json");
  const remote = join(root, "origin.git");
  const dir = join(root, "repos", "notes");
  assert.equal((await runProcess("git", ["init", "--bare", remote])).code, 0);
  assert.equal((await runProcess("git", ["init", dir])).code, 0);
  await writeFile(
    file,
    JSON.stringify({
      schemaVersion: 4,
      repositories: [
        { name: "notes", local: true },
        { name: "api", url: remote },
      ],
    }),
  );
  const cli = (...args: string[]) =>
    runCli([...args, "--manifest", file, "--json"]);
  const preview = await cli("install", "--dry-run");
  assert.equal(JSON.parse(preview.stdout)[1].state, "WOULD_CLONE");
  const install = await cli("install");
  assert.equal(JSON.parse(install.stdout)[1].state, "CLONED");
  const status = JSON.parse((await cli("check")).stdout);
  assert.equal(status[0].state, "CLEAN");
  assert.notEqual(status[1].state, "CLEAN");
  const updates = JSON.parse((await cli("update", "--dry-run")).stdout);
  assert.equal(updates[0].kind, "SKIP_LOCAL");
  assert.notEqual(updates[1].kind, "SKIP_LOCAL");
});
