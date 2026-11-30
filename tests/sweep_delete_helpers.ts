import assert from "node:assert/strict";
import type { GitResult, GitRunner } from "@/git.ts";
import { g } from "./sweep_helpers.ts";

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await g.run(args, cwd);
  assert.deepEqual(result.code, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** A new commit on top of `parent`, made without touching any ref. */
export function commitOn(cwd: string, parent: string): Promise<string> {
  const tree = `${parent}^{tree}`;
  return git(cwd, "commit-tree", tree, "-p", parent, "-m", "late");
}

export interface Moment {
  /** Which git call to act on: a prefix of its arguments. */
  at: string;
  when: "before" | "after";
  act: () => Promise<unknown>;
}

/** Real git, which does something else once, around a chosen call. */
export function during({ at, when, act }: Moment): GitRunner {
  let done = false;
  return {
    async run(args: string[], cwd?: string): Promise<GitResult> {
      const now = !done && args.join(" ").startsWith(at);
      done ||= now;
      if (now && when === "before") await act();
      const result = await g.run(args, cwd);
      if (now && when === "after") await act();
      return result;
    },
  };
}

/** Real git, except that calls starting with `at` fail. */
export function failing(at: string, stderr: string): GitRunner {
  return {
    run(args: string[], cwd?: string): Promise<GitResult> {
      return args.join(" ").startsWith(at)
        ? Promise.resolve({ code: 128, stdout: "", stderr })
        : g.run(args, cwd);
    },
  };
}
