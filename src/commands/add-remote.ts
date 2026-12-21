import { type GitRunner, SystemGit } from "@/git.ts";
import { createGitHubRepo } from "@/remote.ts";
import { BARE_DEFAULT_HOST } from "@/resolve.ts";
import type { RemoteRepositoryEntry } from "@/types.ts";
import type { CliOptions, EditRow } from "@/shared.ts";

/** The programs `add --create` runs, replaceable in tests. */
export interface CreateRunners {
  git: GitRunner;
  gh: GitRunner;
}

/**
 * `add --create`: look for the remote with `git ls-remote` and, if it is
 * missing, create it with `gh`. A dry run looks too, or it could not say what a
 * real run does, but creates nothing. Returns the rows to print, or an error.
 */
export async function createMissingRemote(
  repository: RemoteRepositoryEntry,
  host: string,
  opts: Pick<CliOptions, "dryRun" | "visibility">,
  runners: CreateRunners = { git: new SystemGit(), gh: new SystemGit("gh") },
): Promise<EditRow[] | string> {
  // Extensible for GitHub Enterprise instances in the future.
  if (host !== BARE_DEFAULT_HOST) {
    return `--create is only supported for GitHub-hosted repositories (host: ${host})`;
  }
  const { name, url } = repository;
  const probe = await runners.git.run(["ls-remote", "--exit-code", url]);
  if (probe.code === 0) return [];

  const visibility = opts.visibility ?? "private";
  if (visibility !== "public" && visibility !== "private") {
    return `--visibility must be "public" or "private", got "${visibility}"`;
  }
  const slug = new URL(url).pathname.replace(/^\//, "").replace(/\.git$/, "");
  if (opts.dryRun) {
    const detail = `${slug} (${visibility})`;
    return [{ name, action: "WOULD_CREATE_REMOTE", detail }];
  }

  try {
    const created = await createGitHubRepo(runners.gh, slug, visibility);
    if (!created.ok) {
      return `failed to create ${slug}: ${created.stderr ?? ""}`.trimEnd();
    }
  } catch {
    return `gh CLI is not available; cannot create ${slug}. Install gh or add manually with --url`;
  }
  return [{ name, action: "REMOTE_CREATED" }];
}
