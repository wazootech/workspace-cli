import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "@std/path";
import { parseCliArgs } from "@/cli-args.ts";
import { run } from "@/commands/retire.ts";
import type { GitRunner } from "@/git.ts";
import { makeTempDir, readText } from "./helpers.ts";

const raw = `{
  "owner": "acme",
  "repositories": [
    "keep",
    {"name":"demo", "url":"git@github.com:team/project.git"}
  ]
}`;
const source = "team/project";
const destination = "history/project";

class GitHub implements GitRunner {
  writes: string[] = [];
  archived = false;
  moved = false;
  admin = true;
  occupied = false;
  rejectArchived = false;
  fail = false;
  id = 7;
  wrongDestination = false;
  missingOrg = false;
  checkedRedirect = false;
  async run(args: string[]) {
    assert.deepEqual(args.slice(0, 3), ["api", "--hostname", "github.com"]);
    const [, , , path, , method, , field] = args;
    const ok = (body: unknown) => ({
      code: 0,
      stdout: JSON.stringify(body),
      stderr: "",
    });
    const error = (stderr: string) => ({ code: 1, stdout: "", stderr });
    if (method) this.writes.push(`${method} ${path} ${field}`);
    if (this.moved && path === "repos/" + source) this.checkedRedirect = true;
    if (path === "orgs/history" && this.missingOrg)
      return error("gh: Not Found (HTTP 404)");
    if (path === "orgs/history") return ok({ login: "history" });
    if (path === `repos/${destination}` && !this.moved && !this.occupied)
      return error("gh: Not Found (HTTP 404)");
    if (method === "POST") {
      if (this.rejectArchived && this.archived)
        return error("gh: Cannot transfer an archived repository (HTTP 422)");
      if (this.fail) return error("gh: transfer denied (HTTP 403)");
      this.moved = true;
      return ok({});
    }
    if (method === "PATCH") this.archived = field === "archived=true";
    return ok({
      id:
        this.wrongDestination && path === "repos/" + destination ? 31 : this.id,
      full_name: this.moved ? destination : source,
      archived: this.archived,
      has_pages: true,
      private: true,
      permissions: { admin: this.admin },
    });
  }
}
async function setup(t: TestContext, ...flags: string[]) {
  const root = await makeTempDir();
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "workspace.json");
  await writeFile(file, raw);
  const opts = parseCliArgs([
    "retire",
    "demo",
    "--to",
    "history",
    "--manifest",
    file,
    ...flags,
  ]);
  return { file, opts, gh: new GitHub() };
}
const unexpected = async (): Promise<boolean> =>
  assert.fail("unexpected confirmation");

test("retire rejects unknown or misleading flags", () => {
  for (const args of [
    "retire demo --dryrun -y",
    "retire demo --yes=false",
    "retire demo --force",
    "remove demo -y",
    "remove demo --to org",
  ])
    assert.throws(() => parseCliArgs(args.split(" ")));
});

test("dry run and declining confirmation preserve the manifest and remote", async (t) => {
  const { file, opts, gh } = await setup(t, "--dry-run");
  assert.equal(await run(opts, gh, unexpected), 0);
  opts.dryRun = false;
  assert.equal(await run(opts, gh, async () => false), 1);
  assert.deepEqual(gh.writes, []);
  assert.equal(await readText(file), raw);
});

test("retire uses the remote name, removes only the alias and checks the redirect", async (t) => {
  const { file, opts, gh } = await setup(t, "-y");
  assert.equal(await run(opts, gh, unexpected), 0);
  assert.deepEqual(gh.writes, [
    "PATCH repos/team/project archived=true",
    "POST repos/team/project/transfer new_owner=history",
  ]);
  assert.equal(gh.checkedRedirect, true);
  assert.deepEqual(JSON.parse(await readText(file)).repositories, ["keep"]);
});

test("retire retries an archive refusal and archives the transferred repo", async (t) => {
  const { opts, gh } = await setup(t);
  gh.archived = true;
  gh.rejectArchived = true;
  assert.equal(await run(opts, gh, async () => true), 0);
  assert.deepEqual(gh.writes, [
    "POST repos/team/project/transfer new_owner=history",
    "PATCH repos/team/project archived=false",
    "POST repos/team/project/transfer new_owner=history",
    "PATCH repos/history/project archived=true",
  ]);
});

test("a failed retry restores archive status without removing the entry", async (t) => {
  const { file, opts, gh } = await setup(t, "--yes");
  gh.fail = true;
  gh.rejectArchived = true;
  await assert.rejects(run(opts, gh, unexpected), /transfer denied/);
  assert.equal(gh.archived, true);
  assert.equal(await readText(file), raw);
});

test("even -y refuses missing admin, collisions and non-GitHub sources", async (t) => {
  const { file, opts, gh } = await setup(t, "-y");
  gh.admin = false;
  await assert.rejects(run(opts, gh, unexpected), /Admin access/);
  gh.admin = true;
  gh.occupied = true;
  await assert.rejects(run(opts, gh, unexpected), /already exists/);
  await writeFile(file, raw.replace("github.com", "example.org"));
  await assert.rejects(run(opts, gh, unexpected), /GitHub.com/);
  assert.deepEqual(gh.writes, []);
});

test("retire refuses edits made during confirmation", async (t) => {
  const { file, opts, gh } = await setup(t);
  await assert.rejects(
    run(opts, gh, async () => {
      await writeFile(file, raw + "\n");
      return true;
    }),
    /Manifest changed/,
  );
  assert.deepEqual(gh.writes, []);
});

test("a changed repository identity invalidates the confirmation", async (t) => {
  const { opts, gh } = await setup(t);
  await assert.rejects(
    run(opts, gh, async () => {
      gh.id++;
      return true;
    }),
    /changed during confirmation/,
  );
  assert.deepEqual(gh.writes, []);
});
test("an unrelated transfer error never triggers unarchiving", async (t) => {
  const { file, opts, gh } = await setup(t, "-y");
  gh.fail = true;
  await assert.rejects(run(opts, gh, unexpected), /transfer denied/);
  assert.equal(gh.writes.length, 2);
  assert.equal(gh.archived, true);
  assert.equal(await readText(file), raw);
});

test("a missing organization blocks even a dry run", async (t) => {
  const { opts, gh } = await setup(t, "--dry-run");
  gh.missingOrg = true;
  await assert.rejects(run(opts, gh, unexpected), /Not Found/);
  assert.deepEqual(gh.writes, []);
});

test("a different destination ID stops retirement before editing the manifest", async (t) => {
  const { file, opts, gh } = await setup(t, "--yes");
  gh.wrongDestination = true;
  await assert.rejects(run(opts, gh, unexpected), /Unexpected repository/);
  assert.equal(await readText(file), raw);
});
