import { basename, join } from "@std/path";
import { readDirectory } from "@/runtime.ts";

/** One path visited by {@link walkDirectoryTree}. */
export interface WalkEntry {
  /** Path as joined from the walked root, never canonicalised. */
  path: string;
  /** Basename of the entry. */
  name: string;
  /** Whether the entry is a directory. Symlinks are never followed. */
  isDirectory: boolean;
}

/**
 * Walk `root` depth-first, returning directories and — when `includeFiles` is
 * true — files. Replaces `@std/fs`'s `walk`, which is Deno-only.
 *
 * Semantics are deliberately the ones `@std/fs/walk` had:
 *
 *  - the root itself is returned first, as a directory, so callers written
 *    against `walk` keep working unchanged;
 *  - `maxDepth` counts the root as depth 0, and a negative value walks nothing;
 *  - `skip` patterns are matched against the **whole path**, not the basename,
 *    and a skipped directory is neither returned nor descended into;
 *  - symlinks are never followed: a symlinked directory is not an
 *    `isDirectory: true` entry, its contents are not walked, and it is only
 *    returned at all when `includeFiles` is set.
 *
 * Unlike `walk` this returns a sorted-by-traversal array rather than an async
 * generator, because the CLI collects every result before ranking it anyway.
 */
export async function walkDirectoryTree(
  root: string,
  options: {
    maxDepth?: number;
    includeFiles?: boolean;
    skip?: RegExp[];
    skipUnreadable?: boolean;
  } = {},
): Promise<WalkEntry[]> {
  const { maxDepth = Infinity, includeFiles = true, skip = [] } = options;
  if (maxDepth < 0) return [];

  const isSkipped = (candidate: string) =>
    skip.some((pattern) => candidate.match(pattern) !== null);
  const found: WalkEntry[] = [];

  const visit = async (dir: string, depth: number): Promise<void> => {
    if (isSkipped(dir)) return;
    found.push({ path: dir, name: basename(dir), isDirectory: true });
    if (depth >= maxDepth) return;

    const entries = options.skipUnreadable
      ? await readDirectory(dir).catch(() => [])
      : await readDirectory(dir);
    for (const entry of entries) {
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory) {
        await visit(entryPath, depth + 1);
      } else if (includeFiles && !isSkipped(entryPath)) {
        found.push({ path: entryPath, name: entry.name, isDirectory: false });
      }
    }
  };

  await visit(root, 0);
  return found;
}
