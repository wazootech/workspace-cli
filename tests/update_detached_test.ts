import { test } from "node:test";
import assert from "node:assert/strict";
import { runUpdate } from "@/update.ts";
import { ROOT_LABEL } from "@/types.ts";
import { makeTempDir } from "./helpers.ts";
import { git } from "./origin_head_helpers.ts";
import {
  advanceMain,
  g,
  makeRepoWithMain,
  pathsFor,
  removeTempDir,
  sha,
} from "./sweep_helpers.ts";

for (const root of [false, true]) {
  const name = root ? ROOT_LABEL : "a";
  const target = root ? "the workspace root" : "a managed checkout";
  test(`update skips a detached HEAD in ${target} before fetching`, async () => {
    const dir = await makeTempDir();
    try {
      const work = await makeRepoWithMain(dir, "a");
      await git(work, "switch", "--detach");
      const before = await sha(work, "HEAD");
      await advanceMain(dir, "a");
      const manifest = { repositories: root ? [] : [{ name, url: "u" }] };
      const paths = pathsFor(root ? work : dir);
      for (const dryRun of [false, true]) {
        const rows = await runUpdate(g, manifest, paths, { dryRun });
        assert.deepEqual(rows, [
          { kind: "SKIP_FEATURE", name, detail: "detached HEAD" },
        ]);
        assert.equal(await sha(work, "HEAD"), before);
        assert.equal(await sha(work, "main"), before);
        assert.equal(await sha(work, "origin/main"), before);
      }
    } finally {
      await removeTempDir(dir);
    }
  });
}
