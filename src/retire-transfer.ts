import type { GitRunner } from "./git.ts";
import { github, lookup, type Retirement } from "./retire-github.ts";

async function archive(gh: GitRunner, slug: string, value: boolean) {
  await github(gh, `repos/${slug}`, ["-X", "PATCH", "-F", `archived=${value}`]);
}

/** retireRemote archives first and retries only an explicit archived-repository refusal. */
export async function retireRemote(gh: GitRunner, plan: Retirement) {
  const { repo, destination } = plan;
  if (!repo.archived) await archive(gh, repo.full_name, true);
  const move = () =>
    github(gh, `repos/${repo.full_name}/transfer`, [
      "-X",
      "POST",
      "-f",
      `new_owner=${destination.split("/")[0]}`,
    ]);
  try {
    await move();
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !/cannot transfer (?:an )?archived|repository is archived|unarchive .*before/i.test(
        error.message,
      )
    )
      throw error;
    await archive(gh, repo.full_name, false);
    try {
      await move();
      return await verifyTransfer(gh, plan);
    } catch (retry) {
      await restoreArchive(gh, plan);
      throw retry;
    }
  }
  await verifyTransfer(gh, plan);
}

async function restoreArchive(
  gh: GitRunner,
  { repo, destination }: Retirement,
) {
  try {
    const current = await lookup(gh, repo.full_name);
    if (
      current?.id === repo.id &&
      [repo.full_name, destination].some(
        (slug) => slug.toLowerCase() === current.full_name.toLowerCase(),
      )
    ) {
      if (!current.archived) await archive(gh, current.full_name, true);
      return;
    }
  } catch {
    // Preserve the original transfer failure.
  }
  console.error(
    "WARNING: unable to restore archive status. Check both organizations immediately.",
  );
}

async function verifyTransfer(
  gh: GitRunner,
  { repo, destination }: Retirement,
) {
  for (let attempt = 0; attempt < 10; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000));
    const moved = await lookup(gh, destination, true);
    if (!moved) continue;
    if (
      moved.id !== repo.id ||
      moved.full_name.toLowerCase() !== destination.toLowerCase()
    )
      throw new Error(`Unexpected repository at ${destination}`);
    if (!moved.archived) {
      await archive(gh, destination, true);
      continue;
    }
    return;
  }
  throw new Error(`Transfer or archive not confirmed at ${destination}`);
}

/** checkRedirect checks that GitHub resolves the old repository URL to the transferred repo. */
export async function checkRedirect(
  gh: GitRunner,
  { repo, destination }: Retirement,
) {
  try {
    if (!repo.private) {
      const url = "https://github.com/" + repo.full_name;
      const response = await fetch(url, {
        method: "HEAD",
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      const location = response.headers.get("location");
      if (
        response.status >= 300 &&
        response.status < 400 &&
        location &&
        new URL(location, url).href.toLowerCase() ===
          "https://github.com/" + destination.toLowerCase()
      )
        return;
    } else {
      const old = await lookup(gh, repo.full_name);
      if (
        old?.id === repo.id &&
        old.full_name.toLowerCase() === destination.toLowerCase()
      )
        return;
    }
  } catch {
    // A redirect check must not undo or hide a completed retirement.
  }
  console.error(
    `WARNING: could not verify redirect from https://github.com/${repo.full_name} to ${destination}`,
  );
}
