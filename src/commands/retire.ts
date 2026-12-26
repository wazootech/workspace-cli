import type { CliOptions } from "@/cli-options.ts";
import { SystemGit, type GitRunner } from "@/git.ts";
import {
  applyEntryEdit,
  manifestExtension,
  resolveManifestPath,
} from "@/manifest-load.ts";
import { validateManifestText } from "@/manifest-normalize.ts";
import { warnOnStderr } from "@/manifest-shape.ts";
import { validateOwnerSegment, validateRepositoryName } from "@/names.ts";
import { printRows } from "@/output.ts";
import { preflight } from "@/retire-github.ts";
import { explainFailure, removeCommand } from "@/retire-recovery.ts";
import { checkRedirect, retireRemote } from "@/retire-transfer.ts";
import { readTextFile, terminalLines, writeTextFile } from "@/runtime.ts";

async function confirm() {
  const lines = terminalLines();
  if (!lines)
    throw new Error(
      "Retirement needs a person's approval, and there is no interactive terminal to ask in. Show a person the --dry-run output, and pass -y only after they approve.",
    );
  console.error("Proceed with retirement? [y/N]");
  try {
    for await (const answer of lines) return /^(y|yes)$/i.test(answer.trim());
    return false;
  } finally {
    lines.close();
  }
}

function sourceSlug(url?: string) {
  const match = url?.match(
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+)\/([^/]+?)\/?$/i,
  );
  if (!match)
    throw new Error(
      "retire requires a GitHub.com repository in the selected manifest",
    );
  return (
    validateOwnerSegment(match[1]) +
    "/" +
    validateRepositoryName(match[2].replace(/\.git$/i, ""))
  );
}

async function prepare(opts: CliOptions) {
  const [name] = opts.positional;
  if (!name || opts.positional.length !== 1 || !opts.to)
    throw new Error("Usage: wspace retire <repo> --to <org> [--dry-run] [-y]");
  const to = validateOwnerSegment(opts.to);
  const path = await resolveManifestPath(opts);
  const raw = await readTextFile(path);
  const manifest = validateManifestText(raw, path, warnOnStderr);
  const entry = manifest.repositories.find((r) => r.name === name);
  if (!entry) throw new Error(`Repository "${name}" not found in manifest`);
  const source = sourceSlug(entry.url);
  const updated = applyEntryEdit(
    raw,
    manifestExtension(path),
    "remove",
    undefined,
    name,
    manifest,
  );
  if (updated === undefined) throw new Error("Cannot edit manifest");
  validateManifestText(updated, path);
  async function unchanged() {
    if ((await readTextFile(path)) !== raw)
      throw new Error(`Manifest changed: ${path}. Review it manually.`);
  }
  return { name, to, source, path, updated, unchanged };
}

/** run retires one explicit repository, leaving its checkout on disk. */
export async function run(
  opts: CliOptions,
  gh: GitRunner = new SystemGit("gh"),
  approve = confirm,
): Promise<number> {
  const { name, to, source, path, updated, unchanged } = await prepare(opts);
  const removal = removeCommand(name, opts.manifestPath ? path : undefined);
  const plan = await preflight(gh, source, to, removal);
  const { repo, destination } = plan;
  console.error(
    `Archive ${repo.full_name} and transfer ownership to ${destination}. Remove "${name}" from ${path}. The local checkout stays on disk.`,
  );
  if (repo.has_pages)
    console.error("WARNING: GitHub Pages URLs do not redirect after transfer.");
  if (!opts.dryRun) {
    if (!opts.yes && !(await approve())) {
      console.error("Retirement cancelled.");
      return 1;
    }
    if (!opts.yes) {
      const fresh = await preflight(gh, source, to, removal);
      if (
        fresh.repo.id !== repo.id ||
        fresh.repo.has_pages !== repo.has_pages ||
        fresh.repo.archived !== repo.archived
      )
        throw new Error(
          "Repository changed during confirmation. Review a new dry run.",
        );
    }
    await unchanged();
    try {
      await retireRemote(gh, plan);
      await unchanged();
      await writeTextFile(path, updated);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const advice = await explainFailure(gh, plan, removal, path);
      throw new Error(`${reason}\n${advice}`, { cause: error });
    }
    await checkRedirect(gh, plan);
  }
  printRows(
    [
      {
        name,
        source,
        destination,
        action: opts.dryRun ? "WOULD_RETIRE" : "RETIRED",
      },
    ],
    opts.json,
  );
  return 0;
}
