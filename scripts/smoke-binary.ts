/**
 * smoke-binary runs a compiled `wspace` end to end: `--help`, then
 * `wspace check` in a temporary workspace holding a real clone of a real
 * remote, once clean and once dirty. It also proves that the binary ignores
 * `.env` and `bunfig.toml` in the directory it runs from: a compiled Bun binary
 * loads both by default, so a `bunfig.toml` preload there would execute.
 *
 * Usage: `bun scripts/smoke-binary.ts <binary>`
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}

function git(cwd: string, ...args: string[]) {
  const config = [
    "user.name=smoke",
    "user.email=smoke@example.invalid",
    "commit.gpgsign=false",
  ].flatMap((setting) => ["-c", setting]);
  const result = run("git", [...config, ...args], cwd);
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
}

/** A workspace whose one repository, `demo`, is a clean clone of a remote. */
function createWorkspace(root: string): string {
  const seed = join(root, "seed");
  const workspace = join(root, "workspace");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", "remote.git");
  git(root, "clone", "--quiet", "remote.git", seed);
  git(seed, "commit", "--quiet", "--allow-empty", "-m", "seed");
  git(seed, "push", "--quiet", "origin", "HEAD:main");
  mkdirSync(workspace);
  git(root, "clone", "--quiet", "remote.git", join(workspace, "repos", "demo"));
  const url = join(root, "remote.git");
  writeFileSync(
    join(workspace, "workspace.json"),
    JSON.stringify({ schemaVersion: 4, repositories: [{ name: "demo", url }] }),
  );
  return workspace;
}

function smoke(binary: string, root: string) {
  const help = run(binary, ["--help"], root);
  assert.equal(help.status, 0, `--help: ${help.stderr}`);
  assert.match(help.stdout, /wspace check/);

  const workspace = createWorkspace(root);
  const write = (path: string, text: string) =>
    writeFileSync(join(workspace, path), text);
  const check = (step: string, code: number, state: string) => {
    const { status, stdout, stderr } = run(
      binary,
      ["check", "--json"],
      workspace,
    );
    assert.equal(status, code, `${step}: exit ${status}\n${stdout}${stderr}`);
    const rows = JSON.parse(stdout) as { name: string; state: string }[];
    assert.deepEqual(
      rows.map((row) => [row.name, row.state]),
      [["demo", state]],
      step,
    );
    console.log(`ok: ${step} (${state}, exit ${code})`);
  };

  check("check on a fresh clone", 0, "CLEAN");
  write(".env", "GIT_DIR=does-not-exist\n");
  check("a .env in the current directory is ignored", 0, "CLEAN");
  write("preload.ts", "process.exit(97);\n");
  write("bunfig.toml", 'preload = ["./preload.ts"]\n');
  check(
    "a bunfig.toml preload in the current directory is ignored",
    0,
    "CLEAN",
  );
  write(join("repos", "demo", "untracked.txt"), "dirty\n");
  check("check with an untracked file", 1, "DIRTY");
}

const [path] = process.argv.slice(2);
if (path === undefined) {
  console.error("Usage: bun scripts/smoke-binary.ts <binary>");
  process.exit(2);
}
const root = mkdtempSync(join(tmpdir(), "wspace-smoke-"));
try {
  smoke(resolve(path), root);
} finally {
  rmSync(root, { recursive: true, force: true });
}
