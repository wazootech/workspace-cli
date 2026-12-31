import { join } from "@std/path";
import type { GitRunner } from "./git.ts";
import { pathExists, readTextFile } from "./runtime.ts";

// Git does not fail on a `.git` directory it cannot accept. It looks in the
// enclosing directories and answers for the repository it finds there, so a
// checkout has to be accepted before any command runs git inside it.

/** Why a checkout git would not answer for is reported. */
export const REJECTED_GIT_DIR = "Git does not accept .git as a repository";

const HEAD = /^(ref: refs\/\S+|[0-9a-f]{40}|[0-9a-f]{64})\n$/;

/**
 * Whether the files show an ordinary `.git` directory, one git certainly
 * accepts. False means unusual or unreadable, not necessarily broken.
 */
export async function isOrdinaryGitDir(gitDir: string): Promise<boolean> {
  try {
    if (!HEAD.test(await readTextFile(join(gitDir, "HEAD")))) return false;
    if (await pathExists(join(gitDir, "commondir"))) return false;
    // `<name>/.` exists only for a directory that can be entered.
    const found = await Promise.all(
      ["objects", "refs"].map((name) => pathExists(`${join(gitDir, name)}/.`)),
    );
    return found.every(Boolean);
  } catch {
    return false;
  }
}

/**
 * Whether git, run in this checkout, would skip its `.git` and answer for an
 * enclosing repository. An ordinary checkout is settled from its files; only an
 * unusual `.git` directory costs a git process.
 */
export async function skipsGitDir(
  g: GitRunner,
  repoPath: string,
): Promise<boolean> {
  const gitDir = join(repoPath, ".git");
  if (await isOrdinaryGitDir(gitDir)) return false;
  // Git follows a `.git` file or fails on it. It never looks past one.
  const isFile = await readTextFile(gitDir).then(
    () => true,
    () => false,
  );
  if (isFile) return false;
  return !(await resolvesGitDir(g, repoPath));
}

/** resolvesGitDir checks both directories and worktree pointer files without walking up. */
export async function resolvesGitDir(
  g: GitRunner,
  repoPath: string,
): Promise<boolean> {
  const args = ["rev-parse", "--resolve-git-dir", ".git"];
  return (await g.run(args, repoPath)).code === 0;
}
