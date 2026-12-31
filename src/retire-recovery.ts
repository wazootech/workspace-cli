import type { GitRunner } from "./git.ts";
import {
  finishSteps,
  lookup,
  type RemoteRepo,
  type Retirement,
} from "./retire-github.ts";

/** removeCommand is the command that removes the entry from the manifest retire was given. */
export function removeCommand(name: string, manifestPath?: string): string {
  const command = `wspace remove ${name}`;
  if (manifestPath === undefined) return command;
  const plain = /^[\w./:-]+$/.test(manifestPath);
  return `${command} --manifest ${plain ? manifestPath : `"${manifestPath}"`}`;
}

/** explainFailure looks up where a failed retirement left the repository and says what to do. */
export async function explainFailure(
  gh: GitRunner,
  { repo, destination }: Retirement,
  removal: string,
  path: string,
): Promise<string> {
  const source = repo.full_name;
  try {
    const moved = await lookup(gh, destination, true);
    if (moved?.id === repo.id)
      return `The transfer succeeded: ${source} is now ${moved.full_name}. Do not run retire again. ${finishSteps(removal, moved)} The manifest is ${path}.`;
    const current = moved ? undefined : await lookup(gh, source);
    if (
      current?.id === repo.id &&
      current.full_name.toLowerCase() === source.toLowerCase()
    )
      return notMoved(repo, current);
  } catch {
    // Without an answer from GitHub, ask for a manual check below.
  }
  return `Check ownership and archive status at ${source} and ${destination} before retrying. Review ${path}.`;
}

function notMoved(before: RemoteRepo, now: RemoteRepo): string {
  const place = `${now.full_name} is still in its original organization`;
  const slug = `github.com/${now.full_name}`;
  if (now.archived)
    return `${place}, and it is archived. The manifest was not changed. A transfer that GitHub accepted can take a few minutes, so check again before retrying. If GitHub refused it, fix the cause and run retire again, or undo the archive with \`gh repo unarchive ${slug}\`.`;
  if (before.archived)
    return `${place}, but it is no longer archived. Archive it again with \`gh repo archive ${slug}\`. The manifest was not changed.`;
  return `${place}, and it is not archived. The manifest was not changed. Fix the cause, then run retire again.`;
}
