import assert from "node:assert/strict";
import { test } from "node:test";
import { parse as parseYaml } from "@std/yaml";
import { readText } from "./helpers.ts";

/**
 * Release binaries contract (issue #29). The workflow distributes the tool, so
 * what may start it, what may write to the repository and what it downloads
 * from third parties are pinned here, along with the asset names the README
 * tells people to download.
 */

const WORKFLOW = ".github/workflows/release-binaries.yml";

interface Job {
  permissions?: Record<string, string>;
  strategy?: { matrix: { include: { target: string; asset: string }[] } };
}

interface Workflow {
  on: Record<string, { types?: string[] } | null>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

async function load(): Promise<Workflow> {
  return parseYaml(await readText(WORKFLOW)) as Workflow;
}

test("release binaries start only from a release or a manual run", async () => {
  const { on } = await load();
  assert.deepEqual(Object.keys(on).sort(), ["release", "workflow_dispatch"]);
  assert.deepEqual(on.release?.types, ["published"]);
});

test("only the attach job can write to the repository", async () => {
  const { permissions, jobs } = await load();
  assert.deepEqual(permissions, {});
  assert.deepEqual(
    Object.entries(jobs).map(([name, job]) => [name, job.permissions]),
    [
      ["build", { contents: "read" }],
      ["attach", { contents: "write" }],
    ],
  );
});

test("release binaries pin every action to a commit", async () => {
  const uses = (await readText(WORKFLOW))
    .split("\n")
    .filter((line) => /^\s*(- )?uses:/.test(line));
  assert(uses.length > 0, "expected the workflow to use actions");
  for (const line of uses) {
    assert.match(line, /uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  }
});

test("the README names every released asset", async () => {
  const { jobs } = await load();
  const include = jobs.build.strategy?.matrix.include ?? [];
  assert.deepEqual(include.map((entry) => entry.target).sort(), [
    "bun-darwin-arm64",
    "bun-darwin-x64",
    "bun-linux-arm64",
    "bun-linux-x64",
    "bun-windows-x64",
  ]);
  const readme = await readText("README.md");
  for (const { asset } of include) {
    assert(readme.includes(`\`${asset}\``), `README.md omits ${asset}`);
  }
});
