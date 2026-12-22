import { join, relative, resolve, SEPARATOR } from "@std/path";
import type { GitRunner } from "./git.ts";
import { mapConcurrent } from "./pool.ts";
import {
  type DirectoryEntry,
  isInsideDirectory,
  isWindows,
  junctionLeaves,
  readDirectory,
  readTextFile,
} from "./runtime.ts";
import type { Hold } from "./sweep-gates.ts";

// Deleting a worktree deletes the repositories inside it, and `git status` does
// not list the ones in ignored folders. So the files themselves are searched.

/** Directories read at once. Reading more at a time was no faster. */
const READ_CONCURRENCY = 16;

/** How many findings a row names before it only counts the rest. */
const NAMED = 3;

/** The one line of a `.git` file. */
const GIT_FILE = /^gitdir: (.+?)\r?\n?$/;

/** What one directory adds to the search. */
interface Visit {
  /** Whether the directory is itself a repository to keep. */
  repository: boolean;
  children: string[];
  /** Links in it that lead out of the worktree. */
  links: string[];
}

/**
 * Whether a checkout is a submodule of this worktree: its repository is stored
 * with the worktree's own. Git itself refuses to remove such a worktree without
 * `--force`, so submodules are left to it. The `.git` file is read here because
 * Windows cannot start git in a directory with a long path.
 */
async function isSubmodule(
  g: GitRunner,
  root: string,
  dir: string,
): Promise<boolean> {
  try {
    const pointer = (await readTextFile(join(dir, ".git"))).match(GIT_FILE);
    const own = await g.run(["rev-parse", "--absolute-git-dir"], root);
    if (!pointer || own.code !== 0) return false;
    const stored = resolve(dir, pointer[1]);
    return await isInsideDirectory(join(own.stdout, "modules"), stored);
  } catch {
    // A `.git` directory, or a file that names nothing: not a submodule's.
    return false;
  }
}

/**
 * Whether git tracks everything in a bare repository, as it does for a fixture.
 * One untracked or ignored file in it may be a commit that is only there.
 */
async function isTracked(
  g: GitRunner,
  root: string,
  dir: string,
): Promise<boolean> {
  const path = relative(root, dir).replaceAll(SEPARATOR, "/");
  const list = ["--literal-pathspecs", "ls-files"];
  const tracked = [...list, "--error-unmatch", "--", `${path}/HEAD`];
  if ((await g.run(tracked, root)).code !== 0) return false;
  const others = await g.run([...list, "--others", "--", path], root);
  return others.code === 0 && others.stdout === "" && others.stderr === "";
}

async function isNestedRepository(
  g: GitRunner,
  root: string,
  dir: string,
  names: Set<string>,
): Promise<boolean> {
  // The worktree's own `.git` is not a nested one.
  if (dir === root) return false;
  if (names.has(".git")) return !(await isSubmodule(g, root, dir));
  const bare = ["head", "objects", "refs"].every((name) => names.has(name));
  return bare && !(await isTracked(g, root, dir));
}

/**
 * Links that git would delete through. Git for Windows empties the directory a
 * junction points to. Any other link is only unlinked.
 */
async function outsideLinks(
  root: string,
  dir: string,
  entries: DirectoryEntry[],
): Promise<string[]> {
  if (!isWindows()) return [];
  const links = entries
    .filter((entry) => entry.isLink)
    .map((entry) => join(dir, entry.name));
  const leaves = await Promise.all(
    links.map((link) => junctionLeaves(link, root)),
  );
  return links.filter((_, i) => leaves[i]);
}

async function visit(g: GitRunner, root: string, dir: string): Promise<Visit> {
  const entries = await readDirectory(dir);
  // Lowercase, because Windows and macOS find `.GIT` as `.git` too.
  const names = new Set(entries.map((entry) => entry.name.toLowerCase()));
  if (await isNestedRepository(g, root, dir, names)) {
    return { repository: true, children: [], links: [] };
  }
  const children = entries
    .filter((entry) => entry.isDirectory && entry.name.toLowerCase() !== ".git")
    .map((entry) => join(dir, entry.name));
  const links = await outsideLinks(root, dir, entries);
  return { repository: false, children, links };
}

function list(root: string, paths: string[]): string {
  // Sorted, because the order a directory is read in differs between systems.
  const named = [...paths]
    .sort()
    .slice(0, NAMED)
    .map((path) => relative(root, path).replaceAll(SEPARATOR, "/"));
  const more = paths.length - named.length;
  return named.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

/**
 * nestedRepositoryHold holds a worktree whose removal would delete another Git
 * repository, or reach through a link to files outside it. Every directory is
 * searched, `node_modules` included, without following links. `--force` does
 * not override it: it speaks for the worktree, not for another repository. A
 * directory that cannot be read may hold a repository, so it holds the worktree.
 */
export async function nestedRepositoryHold(
  g: GitRunner,
  root: string,
): Promise<Hold | undefined> {
  const repositories: string[] = [];
  const links: string[] = [];
  try {
    // Level by level, so that no depth of nesting can exhaust the stack.
    for (let level = [root]; level.length > 0;) {
      const visits = await mapConcurrent(
        level,
        (dir) => visit(g, root, dir),
        READ_CONCURRENCY,
      );
      repositories.push(...level.filter((_, i) => visits[i].repository));
      for (const found of visits) links.push(...found.links);
      level = visits.flatMap((found) => found.children);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const detail = `cannot tell whether it holds another repository: ${reason}`;
    return { kind: "SKIP_UNREADABLE", detail };
  }
  if (repositories.length > 0) {
    const detail = `holds another Git repository: ${list(root, repositories)}; move or delete it first`;
    return { kind: "SKIP_NESTED_REPO", detail };
  }
  if (links.length > 0) {
    const detail = `links to a directory outside it, which git would empty: ${list(root, links)}; remove the link first`;
    return { kind: "SKIP_OUTSIDE_LINK", detail };
  }
  return undefined;
}
