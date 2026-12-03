import process from "node:process";

// Each change runs the area's whole test command, and the tests that use real git
// repositories are slow. So the source is split into areas, and each area runs only
// the tests that cover it. mutation.yml runs one job per area.
const sweep = [
  "src/sweep*.ts",
  "src/branch-*.ts",
  "src/purge.ts",
  "src/commands/sweep.ts",
];
const repositories = [
  "src/git*.ts",
  "src/origin-head.ts",
  "src/remote.ts",
  "src/repo-*.ts",
  "src/status.ts",
  "src/strays.ts",
  "src/update.ts",
];
const areas = {
  sweep: {
    mutate: sweep,
    tests: [
      "sweep_",
      "broken_checkout",
      "shadow_ref",
      "dry_run",
      "integration",
    ],
  },
  repositories: {
    mutate: repositories,
    tests: [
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
    ],
  },
  other: {
    mutate: [
      "src/**/*.ts",
      ...[...sweep, ...repositories].map((files) => `!${files}`),
    ],
    tests: [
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
      "runtime",
      "strays",
      "validate_conflicts",
    ],
  },
};

const area = areas[process.env.MUTATION_AREA];
if (!area) {
  throw new Error(
    `Set MUTATION_AREA to one of: ${Object.keys(areas).join(", ")}`,
  );
}

export default {
  testRunner: "command",
  commandRunner: {
    command: `bun test --bail --timeout 120000 ${area.tests.map((name) => `tests/${name}`).join(" ")}`,
  },
  coverageAnalysis: "off",
  mutate: area.mutate,
  concurrency: 4,
  // Stryker times the tests alone, then runs four at once, which is slower. With the
  // usual limit (1.5 times), tests that were only slow counted as caught.
  timeoutFactor: 5,
  reporters: ["clear-text", "html", "json"],
  thresholds: { break: null },
};
