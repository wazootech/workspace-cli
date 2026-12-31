import process from "node:process";

// The tests that cover each part of the source; the first match counts. Each change runs
// them all, and the ones that use real git repositories are slow.
const repositories = [
  "git",
  "origin_head",
  "repo_status",
  "status",
  "strays",
  "broken_checkout",
  "shadow_ref",
  "concurrency",
  "dry_run",
  "commands",
  "integration",
];
const suites = [
  ["src/git", repositories],
  ["src/origin-head", repositories],
  ["src/remote", repositories],
  ["src/repo-", repositories],
  ["src/status", repositories],
  ["src/strays", repositories],
  ["src/closest", ["schema"]],
  ["src/manifest-", ["schema", "manifest", "local_test", "tags"]],
  ["src/retire", ["retire"]],
  ["src/commands/retire", ["retire"]],
  ["src/update", [...repositories, "update_detached"]],
  [
    "src/",
    [
      "commands",
      "concurrency",
      "dependency_age",
      "bun_release_age",
      "npm_release_age",
      "dry_run",
      "install_force",
      "integration",
      "manifest",
      "path",
      "pool",
      "resolve",
      "retire",
      "runtime",
      "strays",
      "validate_conflicts",
    ],
  ],
];

// These delete files, folders or branches. A changed copy can delete the wrong one, and
// the tests run on your own machine.
const deletes =
  /\*|\/(branch-|sweep|purge|placeholder|runtime|install-force)|^(?!src\/)/;

// A changed copy can also run git or gh on something real. So the tests can't find this
// repository from Stryker's copy of it, reach a git remote over the network, or use your
// GitHub login.
process.env.GIT_CEILING_DIRECTORIES = process.cwd().replaceAll("\\", "/");
process.env.GIT_ALLOW_PROTOCOL = "file";
process.env.GH_TOKEN = "none";

const at = process.argv.findIndex((arg) => arg === "--mutate" || arg === "-m");
if (at === -1) {
  throw new Error("Name the files: bun run mutation --mutate <path>");
}
const files = process.argv[at + 1].split(",");
const unsafe = files.find((file) => deletes.test(file));
if (unsafe) {
  throw new Error(
    `${unsafe}: name files in src/ one by one, and none that deletes things`,
  );
}
const tests = files.flatMap(
  (file) => suites.find(([start]) => file.startsWith(start))?.[1] ?? [],
);

export default {
  testRunner: "command",
  commandRunner: {
    command: `bun test --bail --timeout 120000 ${tests.map((name) => `tests/${name}`).join(" ")}`,
  },
  coverageAnalysis: "off",
  concurrency: 2,
  // Two test runs go at once, which is slower than the one Stryker times first. With
  // the usual limit (1.5 times), tests that were only slow counted as caught.
  timeoutFactor: 5,
  reporters: ["clear-text", "html"],
  thresholds: { break: null },
};
