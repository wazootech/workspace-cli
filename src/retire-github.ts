import type { GitRunner } from "./git.ts";

/** RemoteRepo identifies a repository even when its owner changes. */
export interface RemoteRepo {
  id: number;
  full_name: string;
  archived: boolean;
  has_pages: boolean;
  private: boolean;
  permissions?: { admin?: boolean };
}

/** Retirement identifies the verified source and proposed destination. */
export interface Retirement {
  repo: RemoteRepo;
  destination: string;
}

/** github calls GitHub.com explicitly, regardless of GH_HOST or local remotes. */
export async function github(
  gh: GitRunner,
  path: string,
  args: string[] = [],
  allowMissing = false,
) {
  const result = await gh.run([
    "api",
    "--hostname",
    "github.com",
    path,
    ...args,
  ]);
  if (result.code === 0) return result.stdout;
  if (allowMissing && /\(HTTP 404\)/.test(result.stderr)) return undefined;
  throw new Error(`GitHub ${path}: ${result.stderr || "request failed"}`);
}

/** lookup returns the repository GitHub resolves, including redirects. */
export async function lookup(
  gh: GitRunner,
  slug: string,
  allowMissing = false,
): Promise<RemoteRepo | undefined> {
  const raw = await github(gh, `repos/${slug}`, [], allowMissing);
  if (raw === undefined) return;
  const repo: RemoteRepo = JSON.parse(raw);
  if (
    !Number.isSafeInteger(repo.id) ||
    typeof repo.full_name !== "string" ||
    typeof repo.archived !== "boolean"
  )
    throw new Error(`Invalid GitHub response for ${slug}`);
  return repo;
}

/** finishSteps says how to complete a retirement whose transfer succeeded. */
export function finishSteps(removal: string, repo: RemoteRepo): string {
  const archive = repo.archived
    ? ""
    : `archive it with \`gh repo archive github.com/${repo.full_name}\`, then `;
  return `To finish the retirement, ${archive}remove the manifest entry with \`${removal}\`.`;
}

/** preflight rejects redirected sources and occupied destinations before any writes. */
export async function preflight(
  gh: GitRunner,
  source: string,
  to: string,
  removal: string,
): Promise<Retirement> {
  const repo = await lookup(gh, source);
  if (!repo) throw new Error(`Source ${source} not found`);
  if (repo.full_name.toLowerCase() !== source.toLowerCase()) {
    const [owner] = repo.full_name.split("/");
    const advice =
      owner.toLowerCase() === to.toLowerCase()
        ? `If an earlier retirement moved it: ${finishSteps(removal, repo)}`
        : "Update its URL in the manifest.";
    throw new Error(
      `Source ${source} has moved to ${repo.full_name}. ${advice}`,
    );
  }
  if (repo.permissions?.admin !== true)
    throw new Error(`Admin access required for ${source}`);
  const org = JSON.parse((await github(gh, `orgs/${to}`)) ?? "{}");
  if (
    typeof org.login !== "string" ||
    org.login.toLowerCase() !== to.toLowerCase()
  )
    throw new Error(`Invalid destination organization: ${to}`);
  const destination = `${to}/${repo.full_name.split("/")[1]}`;
  if (await lookup(gh, destination, true))
    throw new Error(`Destination already exists: ${destination}`);
  return { repo, destination };
}
