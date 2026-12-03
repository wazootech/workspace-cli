import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "@std/path";
import { makeTempDir, readText, runCli } from "./helpers.ts";
import { run as runAdd } from "@/commands/add.ts";
import type { CliOptions } from "@/cli-options.ts";
import type { GitRunner } from "@/git.ts";

const MANIFEST = `{
  "schemaVersion": 4,
  "owner": "acme",
  "repositories": ["api"]
}
`;

/** Records the calls it gets and answers each with `code`. */
function recorder(code: number): GitRunner & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    run: (args) => {
      calls.push(args.join(" "));
      return Promise.resolve({ code, stdout: "", stderr: "" });
    },
  };
}

/**
 * Run `add tool --create --json` with fake git and gh, so no test can reach
 * GitHub. `remote` is whether the repository exists there already.
 */
async function addTool(options: Partial<CliOptions>, remote = false) {
  const dir = await makeTempDir();
  const manifestPath = join(dir, "workspace.json");
  const git = recorder(remote ? 0 : 2);
  const gh = recorder(0);
  const { log, error } = console;
  const printed: string[] = [];
  const errors: string[] = [];
  try {
    await writeFile(manifestPath, MANIFEST);
    console.log = (line: string) => printed.push(line);
    console.error = (line: string) => errors.push(line);
    const code = await runAdd(
      {
        command: "add",
        positional: ["tool"],
        create: true,
        json: true,
        dryRun: false,
        manifestPath,
        ...options,
      },
      { git, gh },
    );
    const rows: unknown = printed[0] && JSON.parse(printed[0]);
    const manifest = await readText(manifestPath);
    return { code, rows, errors, manifest, git: git.calls, gh: gh.calls };
  } finally {
    console.log = log;
    console.error = error;
    await rm(dir, { recursive: true });
  }
}

const PROBE = ["ls-remote --exit-code https://github.com/acme/tool"];

test("add --create --dry-run only says that it would create the repository", async () => {
  const result = await addTool({ dryRun: true });
  assert.deepEqual(result.gh, [], "a dry run must not call gh");
  assert.deepEqual(result.git, PROBE);
  assert.deepEqual(result.rows, [
    {
      name: "tool",
      action: "WOULD_CREATE_REMOTE",
      detail: "acme/tool (private)",
    },
    { name: "tool", action: "WOULD_ADD" },
  ]);
  assert.deepEqual(result.manifest, MANIFEST);
  assert.deepEqual(result.code, 0);
});

test("add --create --dry-run names the visibility, and refuses a wrong one", async () => {
  const open = await addTool({ dryRun: true, visibility: "public" });
  assert.match(JSON.stringify(open.rows), /acme\/tool \(public\)/);

  const wrong = await addTool({ dryRun: true, visibility: "secret" });
  assert.deepEqual(wrong.code, 2);
  assert.match(wrong.errors.join(), /--visibility must be/);
  assert.deepEqual([...open.gh, ...wrong.gh], []);
});

test("add --create --dry-run creates nothing for a repository that exists", async () => {
  const result = await addTool({ dryRun: true }, true);
  assert.deepEqual(result.rows, [{ name: "tool", action: "WOULD_ADD" }]);
  assert.deepEqual(result.gh, []);
});

test("add --create without --dry-run still creates the repository", async () => {
  const result = await addTool({});
  assert.deepEqual(result.git, PROBE);
  assert.deepEqual(result.gh, ["repo create acme/tool --private"]);
  assert.deepEqual(result.rows, [
    { name: "tool", action: "REMOTE_CREATED" },
    { name: "tool", action: "ADDED" },
  ]);
  assert.match(result.manifest, /"tool"/);

  const existing = await addTool({ visibility: "public" }, true);
  assert.deepEqual(existing.gh, []);
  assert.deepEqual(existing.rows, [{ name: "tool", action: "ADDED" }]);
});

test("init --dry-run prints what it would create and creates nothing", async () => {
  const dir = await makeTempDir();
  try {
    const manifestPath = join(dir, "workspace.json");
    const args = ["init", "acme/api", "--manifest", manifestPath];
    const preview = await runCli([...args, "--dry-run"]);
    assert.deepEqual(preview.code, 0);
    assert.match(preview.stdout, /Would create .*workspace\.json/);
    assert.match(preview.stdout, /Would create repos\//);
    assert.deepEqual(await readdir(dir), []);

    assert.deepEqual((await runCli(args)).code, 0);
    assert.deepEqual((await readdir(dir)).sort(), ["repos", "workspace.json"]);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("remove --dry-run says that it would remove the entry", async () => {
  const dir = await makeTempDir();
  try {
    const manifestPath = join(dir, "workspace.json");
    await writeFile(manifestPath, MANIFEST);
    const args = ["remove", "api", "--json", "--manifest", manifestPath];
    const { stdout } = await runCli([...args, "--dry-run"]);
    assert.deepEqual(JSON.parse(stdout), [
      { name: "api", action: "WOULD_REMOVE" },
    ]);
    assert.deepEqual(await readText(manifestPath), MANIFEST);
  } finally {
    await rm(dir, { recursive: true });
  }
});
